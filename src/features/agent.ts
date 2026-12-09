// 13. Agent hooks. Agents cannot call plugin commands, but they can read and write files, so a
// worktree the person opted in (the `agentBridge` setting, off by default, plus a per-worktree switch
// in the Worktrees window kept in plugin storage) gets a small file bridge in `<root>/.orcanet/`:
//   status.json            runs, the last build with its errors, the last test run with failures
//   requests/<name>.json   { "action": "build-test", "project": "src/Api/Api.csproj" } from an agent
//   results/<name>.json    the report Orca Dot Net writes back once the action is done
// The same actions answer the `Orca Dot Net: Build and test` command and the panel. A crashed run can
// also be typed into the worktree's agent, and `dotnet build`/`dotnet test` an agent runs in its own
// shell (seen through the `agent.tool.after` hook) fill the Error List.
//
// Safety: a repository is untrusted input. The bridge never writes into, or reads requests from, a
// worktree the person did not switch on, and it never runs a request that was already there when the
// worktree was switched on, that Git tracks (shipped with the repository, or brought in by a checkout
// or pull), or that sits behind a symbolic link. Such files are left alone and reported in the log.
import { execFile } from 'node:child_process'
import { lstat, mkdtemp, readdir, readFile, rm, stat, writeFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { TEST_SOURCE, type AgentAction, type AgentReport, type Discovery, type ProjectInfo, type RunInfo } from '../protocol.ts'
import { DiagnosticCollector, sortDiagnostics } from '../lib/msbuild.ts'
import { parseTrx } from '../lib/testing.ts'
import type { Controller } from '../worker.ts'
import { orcanetDir, rootKey, sameRoot, tail } from './host.ts'

const ACTIONS: AgentAction[] = ['status', 'build', 'test', 'build-test', 'start', 'stop', 'restart', 'logs']
const POLL_MS = 2000
const WRITE_DELAY_MS = 1000
const RESULT_TTL_MS = 60 * 60_000
const README_VERSION = 3
/** Plugin storage key: rootKey → when the person switched the bridge on for that worktree (ms). */
const ROOTS_KEY = 'agentBridgeRoots'

const README = `<!-- orcanet-bridge v${README_VERSION} -->
# Orca Dot Net agent bridge

Orca Dot Net (the Orca Dot Net panel in Orca, an unofficial community plugin) keeps this folder up to date for agents working in this worktree.
Git ignores it (see .gitignore). The person using Orca switched the bridge on for this worktree;
request files that Git tracks, or that were here before it was switched on, are never run.

## Read the current state

\`status.json\` holds the projects Orca Dot Net runs here (status, URLs, exit code, the last log lines of a
crashed run), the last build (errors and warnings with file and line), and the last test run (each
failure with its message, stack trace and location). It is rewritten whenever something changes.

## Ask Orca Dot Net to do something

Write a JSON file into \`requests/\`; Orca Dot Net picks it up within a few seconds, deletes it, and writes
the answer to \`results/<same name>.json\` when the work is done (builds and tests can take minutes):

\`\`\`json
{ "action": "build-test" }
\`\`\`

| action       | does                                                                 |
|--------------|----------------------------------------------------------------------|
| \`status\`     | answers with status.json's content                                   |
| \`build\`      | builds \`project\` (a path relative to the worktree, or a name), else the solution |
| \`test\`       | runs the tests (\`filter\`: a \`dotnet test --filter\` expression)        |
| \`build-test\` | builds, then tests when the build succeeds                           |
| \`start\`, \`stop\`, \`restart\` | runs or stops \`project\` the way the panel does (with this worktree's ports) |
| \`logs\`       | the last log lines of \`project\`                                      |

Example (bash):

\`\`\`sh
echo '{"action":"build-test"}' > .orcanet/requests/check.json
until [ -f .orcanet/results/check.json ]; do sleep 2; done; cat .orcanet/results/check.json
\`\`\`

PowerShell:

\`\`\`powershell
'{"action":"build-test"}' | Set-Content .orcanet/requests/check.json
while (-not (Test-Path .orcanet/results/check.json)) { Start-Sleep 2 }; Get-Content .orcanet/results/check.json
\`\`\`

The answer has the shape of status.json plus \`request: { action, ok, message }\`.
`

type DirectTests = NonNullable<AgentReport['tests']>

export class AgentBridge {
  private poller: ReturnType<typeof setInterval> | null = null
  private writeTimer: ReturnType<typeof setTimeout> | null = null
  private enabledAt = 0
  private enabledValue = false
  private polling = false
  private readonly written = new Set<string>()
  /** Worktrees the person switched the bridge on for: rootKey → since when (ms). */
  private rootsOn: Record<string, number> | null = null
  /** Request files refused once (`path|mtime`), so they are not checked and logged again. */
  private readonly refused = new Set<string>()
  /** Test results of runs made for agents in worktrees that are not focused. */
  private readonly direct = new Map<string, DirectTests>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly c: Controller) {}

  start(): void {
    this.poller ??= setInterval(() => void this.poll(), POLL_MS)
  }

  dispose(): void {
    if (this.poller) clearInterval(this.poller)
    if (this.writeTimer) clearTimeout(this.writeTimer)
    this.poller = null
  }

  /** The `agentBridge` setting: the master switch, off until the person turns it on. */
  private async enabled(): Promise<boolean> {
    if (Date.now() - this.enabledAt > 10_000) {
      this.enabledValue = (await this.c.setting('agentBridge', false)) === true
      this.enabledAt = Date.now()
    }
    return this.enabledValue
  }

  private async rootMap(): Promise<Record<string, number>> {
    if (!this.rootsOn) {
      const stored = await this.c.host.orca.storage.get(ROOTS_KEY).catch(() => null)
      const map: Record<string, number> = {}
      if (stored && typeof stored === 'object' && !Array.isArray(stored))
        for (const [k, v] of Object.entries(stored as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) map[k] = v
      this.rootsOn = map
    }
    return this.rootsOn
  }

  /** Whether the bridge may run at all (the setting) and whether it is on for this worktree. */
  async bridgeState(root: string): Promise<{ allowed: boolean; enabled: boolean }> {
    const allowed = await this.enabled()
    return { allowed, enabled: allowed && (await this.rootMap())[rootKey(root)] !== undefined }
  }

  /**
   * Switches the bridge on or off for one worktree: the person's explicit choice in the panel.
   * Switching it on also turns on the `agentBridge` setting. Requests already in the folder are not run.
   */
  async setBridge(root: string, on: boolean): Promise<{ allowed: boolean; enabled: boolean }> {
    const map = { ...(await this.rootMap()) }
    if (on) {
      if (!(await this.enabled())) {
        await this.c.host.orca.settings.set('agentBridge', true)
        this.enabledValue = true
        this.enabledAt = Date.now()
      }
      map[rootKey(root)] = Date.now()
    } else delete map[rootKey(root)]
    this.rootsOn = map
    await this.c.host.orca.storage.set(ROOTS_KEY, map)
    this.written.delete(rootKey(root))
    if (on) await this.writeStatus(root).catch((e) => this.c.log(`agent bridge: ${(e as Error).message}`))
    return this.bridgeState(root)
  }

  /** The focused worktree and every worktree with a run, among those the bridge is switched on for. */
  private async roots(): Promise<{ root: string; since: number }[]> {
    if (!(await this.enabled())) return []
    const map = await this.rootMap()
    const out = new Map<string, string>()
    const d = this.c.currentDiscovery()
    if (d?.projects.length) out.set(rootKey(d.root), d.root)
    for (const r of this.c.allRuns()) out.set(rootKey(r.root), r.root)
    return [...out.entries()].filter(([k]) => map[k] !== undefined).map(([k, root]) => ({ root, since: map[k] }))
  }

  /** Something changed: rewrite status.json soon. */
  touch(): void {
    if (this.writeTimer) return
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null
      void this.writeAll()
    }, WRITE_DELAY_MS)
  }

  private async writeAll(): Promise<void> {
    for (const { root } of await this.roots()) await this.writeStatus(root).catch((e) => this.c.log(`agent bridge: ${(e as Error).message}`))
  }

  private async writeJson(file: string, value: unknown): Promise<void> {
    // Write then rename, so an agent never reads half a file.
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(tmp, file)
  }

  private async writeStatus(root: string): Promise<void> {
    const dir = await orcanetDir(root)
    if (!this.written.has(rootKey(root))) {
      const readme = path.join(dir, 'README.md')
      let current = ''
      try {
        current = await readFile(readme, 'utf8')
      } catch {
        // Not written yet.
      }
      if (!current.includes(`orcanet-bridge v${README_VERSION}`)) await writeFile(readme, README, 'utf8')
      await orcanetDir(root, 'requests')
      this.written.add(rootKey(root))
    }
    await this.writeJson(path.join(dir, 'status.json'), await this.report(root))
  }

  // ---------------------------------------------------------------- the report

  async report(root: string): Promise<AgentReport> {
    const d = this.c.discoveryOf(root)
    const runs = this.c.allRuns().filter((r) => sameRoot(r.root, root))
    const build = this.c.buildHistory().find((b) => sameRoot(b.root, root)) ?? null
    const diag = this.c.currentDiagnostics()
    const offset = runs.find((r) => r.portOffset)?.portOffset ?? (await this.c.portInfo(root)).offset
    return {
      generatedAt: new Date().toISOString(),
      workspace: { root, name: d?.workspaceName ?? path.basename(root), branch: null, portOffset: offset },
      runs: runs.map((r) => ({
        project: this.relOf(r, d),
        status: r.status,
        pid: r.pid,
        urls: r.urls,
        exitCode: r.exitCode,
        lastError: r.lastError,
        ...(r.status === 'crashed' || r.status === 'exited' || r.status === 'waiting' ? { log: this.c.logLines(r.projectId, 40) } : {})
      })),
      build: build && {
        target: path.relative(root, build.target).split(path.sep).join('/') || build.targetName,
        action: build.action,
        status: build.status,
        durationMs: build.durationMs,
        errors: build.errors,
        warnings: build.warnings,
        diagnostics: diag.from === build.id ? diag.items.slice(0, 100).map((x) => ({ severity: x.severity, code: x.code, message: x.message, file: x.file, line: x.line, column: x.column })) : []
      },
      tests: this.testsOf(root)
    }
  }

  private relOf(run: RunInfo, d: Discovery | null): string {
    const p = d?.projects.find((x) => x.id === run.projectId)
    return p?.relPath ?? path.relative(run.root, run.projectId).split(path.sep).join('/')
  }

  private testsOf(root: string): AgentReport['tests'] {
    const state = this.c.tests.get()
    if (state.root && sameRoot(state.root, root) && state.history[0]) {
      const last = state.history[0]
      return {
        status: last.status,
        passed: last.passed,
        failed: last.failed,
        skipped: last.skipped,
        durationMs: last.durationMs,
        failures: state.tests
          .filter((t) => t.outcome === 'failed')
          .slice(0, 50)
          .map((t) => ({ name: t.fullName, message: t.message, stackTrace: t.stackTrace, file: t.location?.file ?? null, line: t.location?.line ?? null }))
      }
    }
    return this.direct.get(rootKey(root)) ?? null
  }

  // ---------------------------------------------------------------- requests

  private async poll(): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      for (const { root, since } of await this.roots()) {
        const dir = path.join(root, '.orcanet', 'requests')
        let names: string[]
        try {
          if (!(await realFolder(path.join(root, '.orcanet'))) || !(await realFolder(dir))) continue
          names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.json'))
        } catch {
          continue
        }
        // Only asked when there is a request: requests that came with the repository are never run.
        const tracked = names.length ? await gitTracked(root, '.orcanet') : new Set<string>()
        for (const name of names) {
          const file = path.join(dir, name)
          const info = await lstat(file).catch(() => null)
          if (!info) continue
          const key = `${rootKey(file)}|${info.mtimeMs}`
          if (this.refused.has(key)) continue
          const why = !info.isFile()
            ? 'it is not a plain file'
            : tracked === null
              ? 'Git could not tell whether the repository tracks it'
              : tracked.has(`.orcanet/requests/${name}`.toLowerCase())
                ? 'Git tracks it (it is part of the repository)'
                : info.mtimeMs < since
                  ? 'it was already there when the bridge was switched on for this worktree'
                  : null
          if (why) {
            this.refused.add(key)
            this.c.log(`agent bridge: not running .orcanet/requests/${name} in ${root}: ${why}.`)
            continue
          }
          let request: Record<string, unknown> = {}
          let problem: string | null = null
          try {
            request = JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, '')) as Record<string, unknown>
          } catch (error) {
            // A request still being written: try again next time, unless it stays broken.
            const age = Date.now() - (await stat(file).then((s) => s.mtimeMs).catch(() => 0))
            if (age < 10_000) continue
            problem = `Could not read ${name}: ${(error as Error).message}`
          }
          await rm(file, { force: true })
          const result = name.replace(/[^\w.-]+/g, '_')
          void this.enqueue(async () => {
            const report = problem
              ? { ...(await this.report(root)), request: { action: 'status' as AgentAction, ok: false, message: problem } }
              : await this.run(root, request.action as AgentAction, typeof request.project === 'string' ? request.project : null, typeof request.filter === 'string' ? request.filter : null)
            await this.writeJson(path.join(await orcanetDir(root, 'results'), result), report)
          })
        }
        await this.prune(path.join(root, '.orcanet', 'results'))
      }
    } finally {
      this.polling = false
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async prune(dir: string): Promise<void> {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return
    }
    for (const n of names) {
      const f = path.join(dir, n)
      const at = await stat(f).then((s) => s.mtimeMs).catch(() => Date.now())
      if (Date.now() - at > RESULT_TTL_MS) await rm(f, { force: true }).catch(() => undefined)
    }
  }

  private findProject(d: Discovery, ref: string | null): ProjectInfo | null {
    if (!ref) return null
    const want = ref.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
    return (
      d.projects.find((p) => p.relPath.toLowerCase() === want) ??
      d.projects.find((p) => p.name.toLowerCase() === want || `${p.name}.csproj`.toLowerCase() === want) ??
      null
    )
  }

  /** Runs one action for the worktree at `root` and answers with the report. */
  async run(root: string, action: AgentAction, project: string | null, filter: string | null): Promise<AgentReport> {
    const answer = async (ok: boolean, message: string): Promise<AgentReport> => {
      this.touch()
      return { ...(await this.report(root)), request: { action, ok, message } }
    }
    if (!ACTIONS.includes(action)) return answer(false, `Unknown action "${String(action)}". Use one of ${ACTIONS.join(', ')}.`)
    let d: Discovery
    try {
      d = await this.c.discoverRoot(root)
    } catch (error) {
      return answer(false, (error as Error).message)
    }
    const p = this.findProject(d, project)
    if (project && !p) return answer(false, `No project "${project}" in this worktree.`)
    try {
      switch (action) {
        case 'status':
          return answer(true, 'Current state.')
        case 'logs': {
          if (!p) return answer(false, 'Name the project whose log you want ("project").')
          const lines = this.c.logLines(p.id, 200)
          return { ...(await answer(true, `${lines.length} log lines of ${p.name}.`)), log: lines } as AgentReport
        }
        case 'start':
        case 'stop':
        case 'restart': {
          if (!p) return answer(false, `Name the project to ${action} ("project").`)
          if (action === 'stop') {
            const stopped = await this.c.stop(p.id)
            return answer(stopped, stopped ? `${p.name} stopped.` : `${p.name} was not running.`)
          }
          const info = action === 'start' ? await this.c.start(p.id, undefined, undefined, false) :await this.c.restart(p.id)
          const ready = await this.c.waitReady(p.id, info.startedAt)
          return answer(ready.status === 'running', `${p.name}: ${ready.status}${ready.urls.length ? ` at ${ready.urls.join(', ')}` : ''}${ready.lastError ? ` (${ready.lastError})` : ''}.`)
        }
        case 'build':
        case 'test':
        case 'build-test': {
          const target = p?.id ?? d.solutions[0]?.id ?? d.projects[0]?.id
          if (!target) return answer(false, 'Nothing to build in this worktree.')
          if (action !== 'test') {
            const record = await this.c.waitBuild((await this.c.build(target, 'build', root)).id)
            if (record.status !== 'succeeded' || action === 'build')
              return answer(record.status === 'succeeded', `Build ${record.status}: ${record.errors} error(s), ${record.warnings} warning(s).`)
          }
          const tests = await this.test(root, d, p, filter)
          return answer(tests.ok, tests.message)
        }
      }
    } catch (error) {
      return answer(false, (error as Error).message)
    }
    return answer(false, 'Nothing done.')
  }

  private async test(root: string, d: Discovery, p: ProjectInfo | null, filter: string | null): Promise<{ ok: boolean; message: string }> {
    if (filter && /["`$]/.test(filter)) return { ok: false, message: 'The filter may not contain quotes or $.' }
    const focused = this.c.currentDiscovery()
    if (focused && sameRoot(focused.root, root) && !filter) {
      // The focused worktree: run through the Test Explorer, so the panel shows the results too.
      const record = await this.c.tests.run({ projectIds: p?.kind === 'test' ? [p.id] : undefined })
      for (;;) {
        if (this.c.tests.get().run?.id !== record.id) break
        await new Promise((r) => setTimeout(r, 500))
      }
      const done = this.c.tests.get().history.find((h) => h.id === record.id)
      if (!done) return { ok: false, message: 'The test run did not finish.' }
      if (done.status === 'error') return { ok: false, message: done.error ?? 'The test run failed.' }
      return { ok: done.status === 'passed', message: `${done.passed} passed, ${done.failed} failed, ${done.skipped} skipped.` }
    }
    const target = p?.id ?? d.solutions[0]?.id ?? d.projects.find((x) => x.kind === 'test')?.id
    if (!target) return { ok: false, message: 'No tests in this worktree.' }
    const result = await this.directTests(root, target, filter)
    this.direct.set(rootKey(root), result.tests)
    return { ok: result.ok, message: result.message }
  }

  /** `dotnet test` with a TRX logger, for a worktree the Test Explorer is not showing. */
  private async directTests(root: string, target: string, filter: string | null): Promise<{ ok: boolean; message: string; tests: DirectTests }> {
    const release = this.c.acquire('Running tests for an agent')
    const dir = await mkdtemp(path.join(tmpdir(), 'orcanet-agent-tests-'))
    const started = Date.now()
    try {
      const args = ['test', target, '-c', this.c.prefsNow().configuration, '--logger', 'trx', '--results-directory', dir]
      if (filter) args.push('--filter', filter)
      const result = await this.c.exec(args, root, { source: TEST_SOURCE }).done
      const results = []
      for (const name of (await readdir(dir, { recursive: true })).filter((n) => n.toLowerCase().endsWith('.trx')))
        results.push(...parseTrx(await readFile(path.join(dir, name), 'utf8')))
      const failed = results.filter((r) => r.outcome === 'failed')
      const tests: DirectTests = {
        status: failed.length ? 'failed' : results.length ? 'passed' : 'error',
        passed: results.filter((r) => r.outcome === 'passed').length,
        failed: failed.length,
        skipped: results.filter((r) => r.outcome === 'skipped').length,
        durationMs: Date.now() - started,
        failures: failed.slice(0, 50).map((r) => ({ name: r.name, message: r.message, stackTrace: r.stackTrace, file: r.location?.file ?? null, line: r.location?.line ?? null }))
      }
      if (!results.length) {
        const diagnostics = new DiagnosticCollector()
        for (const line of `${result.stdout}\n${result.stderr}`.split(/\r?\n/)) diagnostics.add(line)
        const message = diagnostics.errors ? `The build failed with ${diagnostics.errors} error(s).` : tail(`${result.stdout}\n${result.stderr}`, 3) || 'No tests ran.'
        return { ok: false, message, tests }
      }
      return { ok: !failed.length, message: `${tests.passed} passed, ${tests.failed} failed, ${tests.skipped} skipped.`, tests }
    } finally {
      release()
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  // ---------------------------------------------------------------- pushing to the agent

  /** A summary of what is failing in the focused worktree, for the agent. */
  async failureSummary(root: string): Promise<string | null> {
    const r = await this.report(root)
    const parts: string[] = []
    const errors = r.build?.diagnostics.filter((x) => x.severity === 'error') ?? []
    if (r.build?.status === 'failed')
      parts.push(`The build failed with ${r.build.errors} error(s):\n${errors.slice(0, 25).map((e) => `${e.file ?? ''}${e.line ? `(${e.line},${e.column ?? 1})` : ''}: ${e.code}: ${e.message}`).join('\n')}`)
    if (r.tests?.failed)
      parts.push(`${r.tests.failed} test(s) failed:\n${r.tests.failures.slice(0, 10).map((f) => `- ${f.name}${f.file ? ` (${f.file}:${f.line})` : ''}\n  ${(f.message ?? '').split('\n').slice(0, 4).join('\n  ')}`).join('\n')}`)
    for (const run of r.runs.filter((x) => x.status === 'crashed'))
      parts.push(`${run.project} crashed (exit code ${run.exitCode ?? '?'}). Last log lines:\n${(run.log ?? []).slice(-25).join('\n')}`)
    if (!parts.length) return null
    return `Orca Dot Net reports problems in this worktree. Please find the causes and fix them.\n\n\`\`\`\n${parts.join('\n\n')}\n\`\`\`\n`
  }

  async crashed(info: RunInfo, workspaceId: string | null): Promise<void> {
    if (!(await this.c.setting('crashToAgent', false))) return
    const log = this.c.logLines(info.projectId, 40).join('\n')
    const body = `The .NET project ${info.projectName} ${info.readyAt ? 'crashed' : 'failed to start'} (exit code ${info.exitCode ?? '?'}). Please find the cause and fix it.\n\n\`\`\`\n${log}\n\`\`\`\n`
    const result = await this.c.sendToAgent(body, workspaceId)
    if (!result.sent) this.c.log(`crash not sent to an agent: ${result.reason ?? 'no agent'}`)
  }

  /** `dotnet build`/`test` an agent ran in its own shell: their errors go to the Error List. */
  toolAfter(event: { workspaceId: string | null; tool: string; input: unknown; output?: unknown }): void {
    const command = commandOf(event.input)
    if (!command || !/\bdotnet\s+(build|test|run|publish|watch|msbuild)\b/i.test(command)) return
    const d = this.c.currentDiscovery()
    if (event.workspaceId && d?.workspaceId && event.workspaceId !== d.workspaceId) return
    const text = textOf(event.output, 2 * 1024 * 1024)
    if (!text) return
    const collector = new DiagnosticCollector()
    for (const line of text.split(/\r?\n/)) collector.add(line)
    if (!collector.items.length) return
    this.c.host.setDiagnostics(sortDiagnostics(collector.items), `agent: ${command.slice(0, 80)}`)
  }
}

/** A real folder, not a symbolic link or junction (a repository could point one somewhere else). */
async function realFolder(dir: string): Promise<boolean> {
  const info = await lstat(dir).catch(() => null)
  return !!info && info.isDirectory() && !info.isSymbolicLink()
}

/**
 * The paths Git tracks under `sub` (relative to the worktree, `/`-separated, lower case). An empty
 * set when Git is missing or `root` is not a repository; null when Git failed otherwise, and then
 * nothing is run.
 */
export function gitTracked(root: string, sub: string): Promise<Set<string> | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', root, 'ls-files', '-z', '--', sub], { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === 'ENOENT' || /not a git repository/i.test(String(stderr))) resolve(new Set())
        else resolve(null)
        return
      }
      resolve(new Set(String(stdout).split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/').toLowerCase())))
    })
  })
}

function commandOf(input: unknown): string | null {
  if (typeof input === 'string') return input
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>
    for (const k of ['command', 'cmd', 'script', 'commandLine']) if (typeof o[k] === 'string') return o[k] as string
  }
  return null
}

/** Every string inside a tool's output (agents shape it differently), up to `max` characters. */
export function textOf(value: unknown, max: number): string {
  const parts: string[] = []
  let size = 0
  const visit = (v: unknown, depth: number) => {
    if (size > max || depth > 6) return
    if (typeof v === 'string') {
      parts.push(v)
      size += v.length
    } else if (Array.isArray(v)) for (const x of v) visit(x, depth + 1)
    else if (v && typeof v === 'object') for (const x of Object.values(v)) visit(x, depth + 1)
  }
  visit(value, 0)
  return parts.join('\n').slice(0, max)
}
