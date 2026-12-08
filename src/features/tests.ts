// 6. Testing: discovers tests with `dotnet test --list-tests`, runs them per test project with a
// TRX logger (and coverlet's XPlat Code Coverage when asked), and keeps the results by workspace.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  TEST_SOURCE,
  type Diagnostic,
  type ProjectInfo,
  type SendResult,
  type TestCase,
  type TestRunRecord,
  type TestState
} from '../protocol.ts'
import { DiagnosticCollector, sortDiagnostics } from '../lib/msbuild.ts'
import { filterFor, mergeCobertura, parseListTests, parseTrx, splitTestName } from '../lib/testing.ts'
import { fail, rootKey, tail, type ExecHandle, type FeatureHost } from './host.ts'

const MAX_HISTORY = 20
/** Longer filters risk Windows' command-line limit; the whole project runs instead. */
const MAX_FILTER = 6000

type Plan = { project: ProjectInfo; filterNames: string[] | null }

const emptyState = (root: string | null): TestState => ({
  root,
  projects: [],
  tests: [],
  discovering: false,
  run: null,
  history: [],
  coverage: null
})

export const keyOf = (projectId: string, fullName: string): string => `${projectId}::${fullName}`

export class Tests {
  private readonly states = new Map<string, TestState>()
  private active: { handle: ExecHandle | null; cancelled: boolean } | null = null

  constructor(private readonly host: FeatureHost) {}

  private current(): TestState {
    const root = this.host.discovery()?.root ?? null
    if (!root) return emptyState(null)
    const key = rootKey(root)
    let state = this.states.get(key)
    if (!state) {
      state = emptyState(root)
      this.states.set(key, state)
    }
    this.syncProjects(state)
    return state
  }

  /** Test projects come from discovery; their tests from the last discovery or run. */
  private syncProjects(state: TestState): void {
    const testProjects = (this.host.discovery()?.projects ?? []).filter((p) => p.kind === 'test')
    state.projects = testProjects.map(
      (p) =>
        state.projects.find((x) => x.projectId === p.id) ?? { projectId: p.id, projectName: p.name, discoveredAt: null, error: null }
    )
    const ids = new Set(testProjects.map((p) => p.id))
    state.tests = state.tests.filter((t) => ids.has(t.projectId))
  }

  get(): TestState {
    return this.current()
  }

  private post(state: TestState): void {
    if (rootKey(state.root ?? '') === rootKey(this.host.discovery()?.root ?? '')) this.host.orca.panels.post('dotnet.tests', state)
  }

  private testProjects(ids?: string[]): ProjectInfo[] {
    const all = (this.host.discovery()?.projects ?? []).filter((p) => p.kind === 'test')
    return ids?.length ? all.filter((p) => ids.includes(p.id)) : all
  }

  private baseArgs(): string[] {
    const prefs = this.host.prefs()
    return ['-c', prefs.configuration, '-nologo', '--property:GenerateFullPaths=true']
  }

  // ---------------------------------------------------------------- discovery

  async discover(projectIds?: string[]): Promise<TestState> {
    await this.host.ensureDiscovery()
    const state = this.current()
    const projects = this.testProjects(projectIds)
    if (!projects.length) fail('invalid_params', 'There are no test projects in this workspace.')
    const release = this.host.acquire('Discovering tests')
    state.discovering = true
    this.post(state)
    const diagnostics = new DiagnosticCollector()
    try {
      for (const project of projects) {
        const handle = this.host.exec(['test', project.id, '--list-tests', ...this.baseArgs()], path.dirname(project.id), { source: TEST_SOURCE })
        const result = await handle.done
        const output = `${result.stdout}\n${result.stderr}`
        for (const line of output.split(/\r?\n/)) diagnostics.add(line)
        const names = parseListTests(result.stdout)
        const entry = state.projects.find((p) => p.projectId === project.id)!
        if (result.code !== 0 && !names.length) {
          entry.error = diagnostics.errors ? `Build failed with ${diagnostics.errors} error(s).` : tail(output, 3) || 'dotnet test --list-tests failed.'
          continue
        }
        entry.error = null
        entry.discoveredAt = Date.now()
        const previous = new Map(state.tests.filter((t) => t.projectId === project.id).map((t) => [t.fullName, t]))
        const listed = names.map((name) => previous.get(name) ?? this.newCase(project.id, name))
        state.tests = [...state.tests.filter((t) => t.projectId !== project.id), ...listed]
        this.post(state)
      }
    } finally {
      state.discovering = false
      release()
      if (diagnostics.items.length) this.host.setDiagnostics(sortDiagnostics(diagnostics.items), 'run: tests')
      this.post(state)
    }
    return state
  }

  private newCase(projectId: string, fullName: string): TestCase {
    return {
      key: keyOf(projectId, fullName),
      projectId,
      fullName,
      filterName: splitTestName(fullName).filterName,
      outcome: 'notrun',
      durationMs: null,
      message: null,
      stackTrace: null,
      stdout: null,
      location: null
    }
  }

  // ---------------------------------------------------------------- runs

  private plan(state: TestState, input: { projectIds?: string[]; keys?: string[]; failedOnly?: boolean }): { plans: Plan[]; scope: string } {
    const projects = this.testProjects()
    const byId = new Map(projects.map((p) => [p.id, p]))
    const pick = (tests: TestCase[]): Plan[] => {
      const groups = new Map<string, string[]>()
      for (const t of tests) groups.set(t.projectId, [...(groups.get(t.projectId) ?? []), t.filterName])
      return [...groups]
        .filter(([id]) => byId.has(id))
        .map(([id, names]) => ({ project: byId.get(id)!, filterNames: filterFor(names).length > MAX_FILTER ? null : names }))
    }
    if (input.keys?.length) {
      const keys = new Set(input.keys)
      const tests = state.tests.filter((t) => keys.has(t.key))
      if (!tests.length) fail('invalid_params', 'Those tests are no longer listed. Discover tests again.')
      return { plans: pick(tests), scope: tests.length === 1 ? splitTestName(tests[0].fullName).method : `${tests.length} tests` }
    }
    if (input.failedOnly) {
      const tests = state.tests.filter((t) => t.outcome === 'failed')
      if (!tests.length) fail('invalid_params', 'No test failed in the last run.')
      return { plans: pick(tests), scope: `${tests.length} failed test${tests.length === 1 ? '' : 's'}` }
    }
    const chosen = input.projectIds?.length ? projects.filter((p) => input.projectIds!.includes(p.id)) : projects
    if (!chosen.length) fail('invalid_params', 'There are no test projects in this workspace.')
    return {
      plans: chosen.map((project) => ({ project, filterNames: null })),
      scope: chosen.length === 1 && input.projectIds?.length ? chosen[0].name : 'All tests'
    }
  }

  async run(input: { projectIds?: string[]; keys?: string[]; failedOnly?: boolean; coverage?: boolean }): Promise<TestRunRecord> {
    await this.host.ensureDiscovery()
    const state = this.current()
    if (state.run) fail('conflict', 'Tests are already running. Cancel the run first.')
    const { plans, scope } = this.plan(state, input)
    const coverage = input.coverage ?? this.host.prefs().coverage
    const release = this.host.acquire(`Running ${scope}`)
    const record: TestRunRecord = {
      id: `t${Date.now()}`,
      startedAt: Date.now(),
      durationMs: null,
      status: 'running',
      scope,
      passed: 0,
      failed: 0,
      skipped: 0,
      total: 0,
      coverage,
      error: null
    }
    state.run = record
    // Mark what is about to run.
    for (const plan of plans) {
      const names = plan.filterNames ? new Set(plan.filterNames) : null
      for (const t of state.tests) if (t.projectId === plan.project.id && (!names || names.has(t.filterName))) t.outcome = 'running'
    }
    this.post(state)
    void this.execute(state, record, plans, coverage).finally(release)
    return record
  }

  private async execute(state: TestState, record: TestRunRecord, plans: Plan[], coverage: boolean): Promise<void> {
    const active = { handle: null as ExecHandle | null, cancelled: false }
    this.active = active
    const diagnostics = new DiagnosticCollector()
    const reports: string[] = []
    let buildFailed = false
    try {
      for (const plan of plans) {
        if (active.cancelled) break
        const dir = await mkdtemp(path.join(tmpdir(), 'orcanet-tests-'))
        try {
          const args = ['test', plan.project.id, ...this.baseArgs(), '--logger', 'trx', '--results-directory', dir]
          if (plan.filterNames) args.push('--filter', filterFor(plan.filterNames))
          const wantsCoverage = coverage && plan.project.packages.some((p) => p.toLowerCase() === 'coverlet.collector')
          if (wantsCoverage) args.push('--collect', 'XPlat Code Coverage')
          active.handle = this.host.exec(args, path.dirname(plan.project.id), { source: TEST_SOURCE })
          const result = await active.handle.done
          for (const line of `${result.stdout}\n${result.stderr}`.split(/\r?\n/)) diagnostics.add(line)
          const files = await listFiles(dir)
          let results = 0
          for (const file of files.filter((f) => f.toLowerCase().endsWith('.trx'))) results += this.apply(state, record, plan.project.id, await readFile(file, 'utf8'))
          for (const file of files.filter((f) => /coverage\.cobertura\.xml$/i.test(f) && !/[\\/]In[\\/]/.test(f)))
            reports.push(await readFile(file, 'utf8'))
          if (result.code !== 0 && !results && !result.cancelled) {
            buildFailed = true
            record.error = diagnostics.errors
              ? `${plan.project.name}: build failed with ${diagnostics.errors} error(s).`
              : `${plan.project.name}: ${tail(`${result.stdout}\n${result.stderr}`, 2) || `dotnet test exited with code ${result.code}`}`
          }
          this.post(state)
        } finally {
          await rm(dir, { recursive: true, force: true }).catch(() => undefined)
        }
      }
    } catch (error) {
      record.error = (error as Error).message
    } finally {
      for (const t of state.tests) if (t.outcome === 'running') t.outcome = 'notrun'
      record.durationMs = Date.now() - record.startedAt
      record.status = active.cancelled ? 'cancelled' : record.failed ? 'failed' : record.error || buildFailed ? 'error' : 'passed'
      if (reports.length) state.coverage = mergeCobertura(reports)
      state.run = null
      state.history = [record, ...state.history].slice(0, MAX_HISTORY)
      this.active = null
      if (diagnostics.items.length) this.host.setDiagnostics(sortDiagnostics(diagnostics.items) as Diagnostic[], 'run: tests')
      this.post(state)
      if (record.status === 'failed' && (await this.host.setting('notifyOnCrash', true)))
        void this.host.notify(`${record.failed} test${record.failed === 1 ? '' : 's'} failed`, `${record.scope}: ${record.passed} passed, ${record.failed} failed.`)
    }
  }

  /** Copies TRX results into the state; returns how many there were. */
  private apply(state: TestState, record: TestRunRecord, projectId: string, trx: string): number {
    const results = parseTrx(trx)
    for (const r of results) {
      if (!r.name) continue
      const key = keyOf(projectId, r.name)
      let test = state.tests.find((t) => t.key === key)
      if (!test) {
        test = this.newCase(projectId, r.name)
        state.tests.push(test)
      }
      Object.assign(test, {
        outcome: r.outcome,
        durationMs: r.durationMs,
        message: r.message,
        stackTrace: r.stackTrace,
        stdout: r.stdout,
        location: r.location
      })
      record.total++
      if (r.outcome === 'passed') record.passed++
      else if (r.outcome === 'failed') record.failed++
      else if (r.outcome === 'skipped') record.skipped++
    }
    return results.length
  }

  async cancel(): Promise<boolean> {
    if (!this.active) return false
    this.active.cancelled = true
    await this.active.handle?.cancel()
    return true
  }

  // ---------------------------------------------------------------- agents

  async sendToAgent(keys?: string[]): Promise<SendResult> {
    const state = this.current()
    const wanted = keys?.length ? new Set(keys) : null
    const failed = state.tests.filter((t) => t.outcome === 'failed' && (!wanted || wanted.has(t.key)))
    if (!failed.length) return { sent: false, agent: null, reason: 'There are no failed tests to send.' }
    const shown = failed.slice(0, 10)
    const names = new Map((this.host.discovery()?.projects ?? []).map((p) => [p.id, p.name]))
    const parts = shown.map((t) => {
      const trace = (t.stackTrace ?? '').split(/\r?\n/).slice(0, 12).join('\n')
      return `### ${t.fullName} (${names.get(t.projectId) ?? 'tests'})\n${t.message ?? '(no message)'}${trace ? `\n${trace}` : ''}`
    })
    const more = failed.length > shown.length ? ` (first ${shown.length} shown)` : ''
    const body = `${failed.length} .NET test${failed.length === 1 ? '' : 's'} failed${more}. Please find the cause and fix it; run \`dotnet test\` to check.\n\n\`\`\`\n${parts.join('\n\n')}\n\`\`\`\n`
    return this.host.sendToAgent(body)
  }
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { recursive: true })
    return entries.map((e) => path.join(dir, e))
  } catch {
    return []
  }
}
