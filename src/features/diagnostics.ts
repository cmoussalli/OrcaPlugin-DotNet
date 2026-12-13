// 12. Diagnostics: live dotnet-counters charts for a running app, and dotnet-trace, dotnet-dump
// and dotnet-gcdump captures written to `<workspace>/.orcanet/diagnostics`.
import { open, readdir, readFile, rm, stat } from 'node:fs/promises'
import { cpus, homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { DIAG_SOURCE, LIVE_STATUSES, type DiagArtifact, type DiagState, type DiagTarget, type DiagTool } from '../protocol.ts'
import { CounterCsv, parseTraceProfiles, toolDuration } from '../lib/counters.ts'
import { appProcess, isWindows, listDotnetProcesses } from '../lib/proc.ts'
import { fail, orcanetDir, rootKey, tail, type ExecHandle, type FeatureHost } from './host.ts'

export const DIAG_TOOLS: DiagTool[] = ['dotnet-counters', 'dotnet-trace', 'dotnet-dump', 'dotnet-gcdump']
const MAX_SAMPLES = 180
const MAX_READ_BYTES = 48 * 1024 * 1024
const SDK_COMMAND = /\bdotnet(\.exe)?"?\s+(run|watch|build|test|msbuild|new|tool|ef|format)\b|MSBuild\.dll|dotnet-watch\.dll|dotnet-(counters|trace|dump|gcdump)/i
const COUNTERS = 'System.Runtime,Microsoft.AspNetCore.Hosting'

const KIND: [RegExp, DiagArtifact['kind']][] = [
  [/\.speedscope\.json$/i, 'speedscope'],
  [/\.chromium\.json$/i, 'chromium'],
  [/\.nettrace$/i, 'trace'],
  [/\.gcdump$/i, 'gcdump'],
  [/\.dmp$|^core_/i, 'dump']
]

const stamp = (): string => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}
const safeName = (name: string): string => name.replace(/\.exe$/i, '').replace(/[^\w.-]+/g, '_') || 'app'

type Session = { handle: ExecHandle; csv: string; offset: number; timer: ReturnType<typeof setInterval>; parser: CounterCsv; reading: boolean }

export class Diagnostics {
  private state: DiagState = { root: null, tools: null, traceProfiles: [], counters: null, folder: null, artifacts: [], busy: null, error: null }
  private session: Session | null = null
  private names = new Map<number, { name: string; projectId: string | null }>()

  constructor(private readonly host: FeatureHost) {}

  private post(): DiagState {
    this.host.orca.panels.post('dotnet.diag', this.state)
    return this.state
  }

  /** Global tools live in ~/.dotnet/tools, which Orca's worker PATH may lack. */
  toolPath(tool: DiagTool): string {
    return path.join(homedir(), '.dotnet', 'tools', isWindows ? `${tool}.exe` : tool)
  }

  private async resolve(tool: DiagTool): Promise<string> {
    try {
      await stat(this.toolPath(tool))
      return this.toolPath(tool)
    } catch {
      return tool
    }
  }

  private async need(tool: DiagTool): Promise<string> {
    if (!this.state.tools) await this.checkTools()
    if (!this.state.tools?.[tool]) fail('unavailable', `${tool} is not installed. Install it from the Diagnostics window first.`)
    return this.resolve(tool)
  }

  private async syncRoot(): Promise<void> {
    const root = this.host.discovery()?.root ?? null
    if (root && (!this.state.root || rootKey(root) !== rootKey(this.state.root))) {
      this.state.root = root
      this.state.folder = path.join(root, '.orcanet', 'diagnostics')
      this.state.artifacts = []
    }
    await this.listArtifacts()
  }

  async get(): Promise<DiagState> {
    await this.syncRoot()
    if (!this.state.tools) await this.checkTools()
    return this.state
  }

  async checkTools(): Promise<DiagState> {
    const cwd = this.host.discovery()?.root ?? homedir()
    const tools = {} as Record<DiagTool, string | null>
    await Promise.all(
      DIAG_TOOLS.map(async (tool) => {
        const result = await this.host.exec(['--version'], cwd, { file: await this.resolve(tool), echo: false }).done
        const version = result.code === 0 ? /\d+\.\d+(\.\d+)*(-[\w.]+)?/.exec(result.stdout)?.[0] ?? result.stdout.trim().split(/\r?\n/)[0] : null
        tools[tool] = version || null
      })
    )
    this.state.tools = tools
    if (tools['dotnet-trace']) {
      const profiles = await this.host.exec(['list-profiles'], cwd, { file: await this.resolve('dotnet-trace'), echo: false }).done
      this.state.traceProfiles = parseTraceProfiles(profiles.stdout)
    }
    return this.post()
  }

  async installTool(tool: DiagTool): Promise<DiagState> {
    if (!DIAG_TOOLS.includes(tool)) fail('invalid_params', `${tool} is not a diagnostics tool Orca Dot Net installs.`)
    if (this.state.busy) fail('conflict', `${this.state.busy} Wait for it to finish.`)
    this.state.busy = `Installing ${tool}…`
    this.state.error = null
    this.post()
    try {
      const verb = this.state.tools?.[tool] ? 'update' : 'install'
      const result = await this.host.exec(['tool', verb, '--global', tool], homedir(), { source: DIAG_SOURCE }).done
      if (result.code !== 0) this.state.error = `dotnet tool ${verb} ${tool} failed: ${tail(`${result.stdout}\n${result.stderr}`, 3)}`
    } finally {
      this.state.busy = null
    }
    return this.checkTools()
  }

  /** The apps Orca Dot Net runs (resolved from `dotnet run` to the app process), then other .NET apps of the workspace. */
  async targets(): Promise<DiagTarget[]> {
    const runs = this.host.runs()
    const roots = [...new Set([this.host.discovery()?.root, ...runs.map((r) => r.root)].filter((r): r is string => !!r))]
    const all = await listDotnetProcesses(roots)
    const out: DiagTarget[] = []
    const used = new Set<number>([process.pid])
    for (const run of runs) {
      if (!run.pid || !LIVE_STATUSES.includes(run.status)) continue
      const app = appProcess(all, run.pid, run.projectName)
      if (!app || used.has(app.pid)) continue
      used.add(app.pid)
      out.push({ pid: app.pid, name: run.projectName, projectId: run.projectId, commandLine: app.commandLine })
    }
    for (const p of all) {
      if (used.has(p.pid) || p.buildServer || SDK_COMMAND.test(p.commandLine)) continue
      // `dotnet.exe` with no app path is the muxer itself (dotnet --info and the like).
      if (/^dotnet(\.exe)?$/i.test(p.name) && !/\.dll\b/i.test(p.commandLine)) continue
      const dll = /([\w.-]+)\.dll\b/i.exec(p.commandLine)?.[1]
      out.push({ pid: p.pid, name: dll ?? p.name.replace(/\.exe$/i, ''), projectId: null, commandLine: p.commandLine })
    }
    for (const t of out) this.names.set(t.pid, { name: t.name, projectId: t.projectId })
    return out
  }

  private checkPid(pid: number): void {
    if (!Number.isInteger(pid) || pid <= 0) fail('invalid_params', 'Not a process id.')
    if (pid === process.pid) fail('invalid_params', 'That is the Orca Dot Net worker itself.')
  }

  private nameOf(pid: number): string {
    return this.names.get(pid)?.name ?? `pid${pid}`
  }

  // ---------------------------------------------------------------- live counters

  async countersStart(pid: number): Promise<DiagState> {
    this.checkPid(pid)
    const tool = await this.need('dotnet-counters')
    await this.countersStop()
    const csv = path.join(tmpdir(), `orcanet-counters-${process.pid}-${pid}-${Date.now()}.csv`)
    const args = ['collect', '-p', String(pid), '--format', 'csv', '-o', csv, '--refresh-interval', '1', '--counters', COUNTERS]
    // Invariant culture: timestamps and numbers in one format whatever the machine's locale.
    const handle = this.host.exec(args, homedir(), { file: tool, source: DIAG_SOURCE, env: { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } })
    const known = this.names.get(pid)
    this.state.counters = { pid, name: known?.name ?? `pid ${pid}`, projectId: known?.projectId ?? null, startedAt: Date.now(), status: 'starting', error: null, samples: [] }
    const session: Session = {
      handle,
      csv,
      offset: 0,
      parser: new CounterCsv(cpus().length || 1),
      reading: false,
      timer: setInterval(() => void this.readCsv(session), 1000)
    }
    this.session = session
    void handle.done.then(async (result) => {
      clearInterval(session.timer)
      await this.readCsv(session, true)
      if (this.session === session) this.session = null
      const c = this.state.counters
      if (c && c.pid === pid && c.status !== 'stopped') {
        c.status = !result.cancelled && result.code !== 0 ? 'error' : 'stopped'
        if (c.status === 'error') c.error = tail(`${result.stdout}\n${result.stderr}`, 3) || `dotnet-counters exited with code ${result.code}.`
        this.post()
      }
      await rm(csv, { force: true }).catch(() => undefined)
    })
    return this.post()
  }

  private async readCsv(session: Session, final = false): Promise<void> {
    if (session.reading && !final) return
    session.reading = true
    try {
      let size = 0
      try {
        size = (await stat(session.csv)).size
      } catch {
        return
      }
      const samples = []
      if (size > session.offset) {
        const fh = await open(session.csv, 'r')
        try {
          const buf = Buffer.alloc(size - session.offset)
          await fh.read(buf, 0, buf.length, session.offset)
          session.offset = size
          samples.push(...session.parser.push(buf.toString('utf8')))
        } finally {
          await fh.close()
        }
      }
      if (final) samples.push(...session.parser.flush())
      const c = this.state.counters
      if (!c || !samples.length || (this.session !== session && !final)) return
      c.samples = [...c.samples, ...samples].slice(-MAX_SAMPLES)
      if (c.status === 'starting') c.status = 'running'
      this.post()
    } finally {
      session.reading = false
    }
  }

  async countersStop(): Promise<DiagState> {
    const s = this.session
    if (s) {
      this.session = null
      clearInterval(s.timer)
      await s.handle.cancel()
      await s.handle.done
      if (this.state.counters) this.state.counters.status = 'stopped'
    }
    return this.post()
  }

  // ---------------------------------------------------------------- captures

  private async capture(label: string, tool: DiagTool, args: (out: string) => string[], ext: string, pid: number): Promise<DiagState> {
    this.checkPid(pid)
    const file = await this.need(tool)
    if (this.state.busy) fail('conflict', `${this.state.busy} Wait for it to finish.`)
    const root = this.host.discovery()?.root
    if (!root) fail('unavailable', 'Open a workspace first: captures are saved in its .orcanet folder.')
    const folder = await orcanetDir(root, 'diagnostics')
    const out = path.join(folder, `${safeName(this.nameOf(pid))}_${stamp()}${ext}`)
    this.state.busy = label
    this.state.error = null
    this.post()
    try {
      const result = await this.host.exec(args(out), folder, { file, source: DIAG_SOURCE }).done
      if (result.code !== 0) this.state.error = `${tool} failed: ${tail(`${result.stdout}\n${result.stderr}`, 3) || `exit code ${result.code}`}`
    } finally {
      this.state.busy = null
    }
    await this.syncRoot()
    return this.post()
  }

  trace(pid: number, seconds: number, profile?: string | null, format?: 'NetTrace' | 'Speedscope' | 'Chromium'): Promise<DiagState> {
    const secs = Math.min(Math.max(Math.round(seconds) || 10, 1), 600)
    if (profile && !/^[\w-]+(,[\w-]+)*$/.test(profile)) fail('invalid_params', `"${profile}" is not a trace profile.`)
    if (format && !['NetTrace', 'Speedscope', 'Chromium'].includes(format)) fail('invalid_params', `Unknown trace format ${format}.`)
    return this.capture(
      `Tracing ${this.nameOf(pid)} for ${secs}s…`,
      'dotnet-trace',
      (out) => ['collect', '-p', String(pid), '--duration', toolDuration(secs), '-o', out, ...(profile ? ['--profile', profile] : []), ...(format && format !== 'NetTrace' ? ['--format', format] : [])],
      '.nettrace',
      pid
    )
  }

  dump(pid: number, type: 'Mini' | 'Heap' | 'Triage' | 'Full'): Promise<DiagState> {
    if (!['Mini', 'Heap', 'Triage', 'Full'].includes(type)) fail('invalid_params', `Unknown dump type ${type}.`)
    return this.capture(`Writing a ${type} dump of ${this.nameOf(pid)}…`, 'dotnet-dump', (out) => ['collect', '-p', String(pid), '--type', type, '-o', out], '.dmp', pid)
  }

  gcdump(pid: number): Promise<DiagState> {
    return this.capture(`Writing a GC heap dump of ${this.nameOf(pid)}…`, 'dotnet-gcdump', (out) => ['collect', '-p', String(pid), '-o', out], '.gcdump', pid)
  }

  private async listArtifacts(): Promise<void> {
    const folder = this.state.folder
    if (!folder) return
    let entries: string[] = []
    try {
      entries = await readdir(folder)
    } catch {
      this.state.artifacts = []
      return
    }
    const out: DiagArtifact[] = []
    for (const name of entries) {
      const kind = KIND.find(([re]) => re.test(name))?.[1]
      if (!kind) continue
      try {
        const s = await stat(path.join(folder, name))
        if (s.isFile()) out.push({ file: path.join(folder, name), name, kind, size: s.size, at: s.mtimeMs })
      } catch {
        // Removed meanwhile.
      }
    }
    this.state.artifacts = out.sort((a, b) => b.at - a.at)
  }

  private artifact(file: string): string {
    const folder = this.state.folder
    const rel = folder ? path.relative(folder, path.resolve(file)) : '..'
    if (!folder || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) fail('invalid_params', 'Not a file in the diagnostics folder.')
    return path.join(folder, rel)
  }

  async read(file: string): Promise<{ name: string; base64: string; size: number }> {
    const full = this.artifact(file)
    const size = (await stat(full)).size
    if (size > MAX_READ_BYTES) fail('too_large', `${path.basename(full)} is ${Math.round(size / 1048576)} MB; open it from ${path.dirname(full)} instead.`)
    return { name: path.basename(full), base64: (await readFile(full)).toString('base64'), size }
  }

  async remove(file: string): Promise<DiagState> {
    await rm(this.artifact(file), { force: true })
    await this.listArtifacts()
    return this.post()
  }

  async dispose(): Promise<void> {
    await this.countersStop().catch(() => undefined)
  }
}
