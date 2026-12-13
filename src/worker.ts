// Orca Dot Net's worker: discovers .NET projects in the focused workspace, runs and stops them,
// builds, and streams their logs to the panel. It owns every dotnet process it starts.
//
// Orca keeps this worker running while the plugin is enabled because the manifest declares a
// status bar item, so apps keep running when the panel closes. A save (or disabling the plugin)
// stops the worker: deactivate() stops every process first so none is left orphaned.
import type { ChildProcess } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  BUILD_SOURCE,
  LIVE_STATUSES,
  type BuildAction,
  type BuildRecord,
  type Diagnostic,
  type Discovery,
  type DotnetApp,
  type FileEntry,
  type DotnetState,
  type LogLine,
  type PinnedEntry,
  type PortInfo,
  type Prefs,
  type ProjectInfo,
  type RunInfo,
  type SendResult,
  type Snapshot
} from './protocol.ts'
import { AgentBridge } from './features/agent.ts'
import { Config } from './features/config.ts'
import { Containers } from './features/containers.ts'
import { Diagnostics } from './features/diagnostics.ts'
import { Ef } from './features/ef.ts'
import { Endpoints } from './features/endpoints.ts'
import { fail, rootKey, type ExecHandle, type ExecOptions, type ExecResult, type FeatureHost } from './features/host.ts'
import { Maui, type Follow, type MauiPlan } from './features/maui.ts'
import { Nuget } from './features/nuget.ts'
import { Publish } from './features/publish.ts'
import { Scaffold } from './features/scaffold.ts'
import { Tests } from './features/tests.ts'
import { Worktrees } from './features/worktrees.ts'
import { annotateApps, instanceRoots } from './lib/apps.ts'
import { discover } from './lib/discovery.ts'
import { shiftEnv, shiftUrls, splitArgs } from './lib/ports.ts'
import { pathKind, revealPath } from './lib/reveal.ts'
import { findLocation, LineSplitter, LogBuffer } from './lib/logs.ts'
import { DiagnosticCollector, sortDiagnostics } from './lib/msbuild.ts'
import {
  commandLine,
  descendants,
  isWindows,
  killTree,
  listDotnetProcesses,
  listeningPorts,
  listRunningDotnet,
  openInDefaultBrowser,
  pidsOnPort,
  spawnDotnet,
  spawnTool,
  terminalCommand
} from './lib/proc.ts'

export const DEFAULT_PREFS: Prefs = {
  configuration: 'Debug',
  runtime: '',
  favorites: [],
  startup: [],
  groups: [],
  profileByProject: {},
  watchByProject: {},
  efProject: '',
  efStartup: '',
  efContext: '',
  httpEnv: '',
  coverage: false,
  worktreePorts: true,
  portStep: 10,
  mauiFramework: {},
  androidDevice: '',
  appleDevice: '',
  mauiUnpackaged: true,
  mauiLogcat: true,
  adbRecent: []
}

const DISCOVERY_TTL_MS = 5000
/** Left out of the Solution Explorer's file view: build output, tool state, VCS folders. */
const HIDDEN_ENTRIES = new Set(['bin', 'obj', '.git', '.vs', '.idea', '.vscode', '.orcanet', 'node_modules', 'testresults', '.ds_store', 'thumbs.db'])
const MAX_LISTED_FILES = 2000
const MAX_BUILD_HISTORY = 30
const MAX_PINS = 50
const POST_BUDGET_BYTES = 200 * 1024
const READY = /Now listening on:|Application started\.|Hosting started|Content root path:/i
const LISTENING = /Now listening on:\s*(\S+)/i
const DASHBOARD = /Login to the dashboard at:?\s*(https?:\/\/\S+)/i
const MAX_EXEC_OUTPUT = 8 * 1024 * 1024
const BUILDISH =
  /^\s*(Building\.\.\.|Determining projects|Restor(e|ing)|All projects are up-to-date|Build (succeeded|FAILED)|Time Elapsed|\d+ (Warning|Error)\(s\)|.+ -> .+)|:\s+(warning|error)\s+\w+\s*:/i

/** Opening a started app in the default browser: its own URL, or an Aspire host's dashboard. */
type BrowserLaunch = { target: 'app' | 'dashboard'; launchUrl?: string; timer: ReturnType<typeof setTimeout> | null; opened: boolean }

type Run = {
  info: RunInfo
  child: ChildProcess | null
  stopRequested: boolean
  exited: Promise<void>
  diagnostics: DiagnosticCollector
  /** Set when this start should open a browser once the app listens. */
  browser: BrowserLaunch | null
  /** MAUI device platforms: dotnet builds, deploys and returns, so its output never means "ready". */
  deployOnly?: boolean
  /** Windows MAUI: up once the app's process exists (watchAppStart), not on any output line. */
  appWatch?: boolean
  /** Android: the app to follow (logcat) once the deploy succeeded. */
  follow?: MauiPlan['follow']
  /** Following a deployed app: there is no dotnet process, only its logcat. */
  following?: Follow | 'starting' | null
}

/** Project kinds that get a browser when they start. */
const BROWSER_KINDS = new Set(['web', 'blazor', 'aspire'])

/** The page to open: the app's first URL (wildcard hosts made local) plus the profile's launchUrl. */
export function browserUrl(base: string, launchUrl?: string): string {
  const root = base.replace(/:\/\/(\+|\*|0\.0\.0\.0|\[::\])/, '://localhost')
  if (!launchUrl) return root
  if (/^https?:\/\//i.test(launchUrl)) return launchUrl
  return `${root.replace(/\/+$/, '')}/${launchUrl.replace(/^\/+/, '')}`
}

type ActiveBuild = { record: BuildRecord; child: ChildProcess; cancelled: boolean }

const normalizeId = (p: string): string => (isWindows ? p.toLowerCase() : p)

/**
 * Wraps text as a bracketed paste, so agent TUIs take a multi-line message as one input. Escape
 * sequences in the text (build or test output can hold any) are removed first: an embedded
 * `ESC[201~` would end the paste early and let the rest act as typed input, Enter included.
 */
export const bracketedPaste = (text: string): string => `\x1b[200~${stripControl(text)}\x1b[201~`

/** Removes ANSI/VT escape sequences and control characters other than tab and newline. */
export function stripControl(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // CSI, including ESC[200~ / ESC[201~
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '') // OSC
    .replace(/\x1b[PX^_][^\x1b]*(\x1b\\)?/g, '') // DCS, SOS, PM, APC
    .replace(/\x1b./g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f\x9b]/g, '')
}

export class Controller {
  private seq = 0
  private readonly logs = new Map<string, LogBuffer>()
  private readonly runs = new Map<string, Run>()
  private readonly projects = new Map<string, { project: ProjectInfo; root: string; workspaceId: string | null; worktree: string }>()
  /** Discoveries of worktrees that are not focused (agent requests, side-by-side runs), by root. */
  private readonly others = new Map<string, Discovery>()
  private ports: PortInfo | null = null
  private builds: BuildRecord[] = []
  private activeBuild: ActiveBuild | null = null
  private diagnostics: Diagnostic[] = []
  private diagnosticsFrom: string | null = null
  private discovery: Discovery | null = null
  private prefs: Prefs = { ...DEFAULT_PREFS }
  private pins: PinnedEntry[] = []
  private dirty = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private lastStatusBar = ''
  private disposed = false
  /** The test run, package or EF command holding the build lock. */
  private job: { label: string } | null = null
  /** dotnet processes started through exec(), stopped with the worker. */
  private readonly tools = new Set<ChildProcess>()

  readonly host: FeatureHost
  readonly tests: Tests
  readonly nuget: Nuget
  readonly publish: Publish
  readonly ef: Ef
  readonly config: Config
  readonly endpoints: Endpoints
  readonly scaffold: Scaffold
  readonly containers: Containers
  readonly diag: Diagnostics
  readonly worktrees: Worktrees
  readonly agent: AgentBridge
  readonly maui: Maui
  /** MAUI projects whose start is still picking or booting a device. */
  private readonly preparing = new Set<string>()

  constructor(private readonly orca: OrcaWorkerApi) {
    this.host = {
      orca,
      discovery: () => this.discovery,
      ensureDiscovery: async (force = false) => {
        const snap = await this.refresh(force)
        if (!this.discovery || !this.discovery.projects.length) fail('unavailable', snap.problem ?? 'No .NET projects in this workspace.')
        return this.discovery
      },
      workspaceRoot: async () => {
        const snap = await this.refresh()
        if (!this.discovery) fail('unavailable', snap.problem ?? 'Open a workspace in Orca first.')
        return this.discovery.root
      },
      project: (id) => this.known(id).project,
      runOf: (id) => this.runs.get(id)?.info,
      runs: () => [...this.runs.values()].map((r) => r.info),
      prefs: () => this.prefs,
      setPrefs: (patch) => this.setPrefs(patch),
      log: (source, text) => {
        this.buffer(source).add(text, 'sys')
        this.scheduleFlush()
      },
      clearLog: (source) => this.clearLogs(source),
      logText: (source, lines) => this.logTail(source, lines).map((l) => l.text),
      exec: (args, cwd, options) => this.exec(args, cwd, options),
      acquire: (label) => this.acquire(label),
      setDiagnostics: (items, from) => {
        this.diagnostics = items
        this.diagnosticsFrom = from
        this.markDirty()
      },
      sendToAgent: (body) => this.sendToAgent(body),
      setting: (key, fallback) => this.setting(key, fallback),
      notify: (title, body) => this.notify(title, body)
    }
    this.tests = new Tests(this.host)
    this.nuget = new Nuget(this.host)
    this.publish = new Publish(this.host)
    this.ef = new Ef(this.host)
    this.config = new Config(this.host)
    this.endpoints = new Endpoints(this.host)
    this.scaffold = new Scaffold(this.host)
    this.containers = new Containers(this.host)
    this.diag = new Diagnostics(this.host)
    this.worktrees = new Worktrees(orca, () => this.prefs)
    this.agent = new AgentBridge(this)
    this.maui = new Maui(this.host)
  }

  // ---------------------------------------------------------------- tools and the build lock

  /** Runs dotnet for a feature (tests, packages, EF, SDK info), streaming into a log source. */
  exec(args: string[], cwd: string, options: ExecOptions = {}): ExecHandle {
    const buffer = options.source ? this.buffer(options.source) : null
    const file = options.file ?? 'dotnet'
    const command = commandLine(args, path.basename(file))
    if (buffer && options.echo !== false) buffer.add(`── ${new Date().toLocaleTimeString()} ${command}`, 'sys')
    const child = spawnTool(file, args, cwd, options.env)
    this.tools.add(child)
    let stdout = ''
    let stderr = ''
    let cancelled = false
    const out = new LineSplitter()
    const err = new LineSplitter()
    const onLines = (lines: string[], stream: 'out' | 'err'): void => {
      if (options.onLine)
        for (const line of lines) {
          try {
            options.onLine(line, stream)
          } catch {
            // A listener's failure must not break the output.
          }
        }
      if (!buffer || !lines.length) return
      for (const line of lines) buffer.add(line, stream)
      this.scheduleFlush()
    }
    if (options.input !== undefined) {
      // A program that exits without reading stdin must not take the worker down with EPIPE.
      child.stdin?.on('error', () => undefined)
      child.stdin?.write(options.input)
      child.stdin?.end()
    }
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < MAX_EXEC_OUTPUT) stdout += chunk
      onLines(out.push(chunk), 'out')
    })
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < MAX_EXEC_OUTPUT) stderr += chunk
      onLines(err.push(chunk), 'err')
    })
    const done = new Promise<ExecResult>((resolve) => {
      let settled = false
      const finish = (code: number | null) => {
        if (settled) return
        settled = true
        this.tools.delete(child)
        onLines(out.flush(), 'out')
        onLines(err.flush(), 'err')
        if (buffer && options.echo !== false) {
          buffer.add(`── ${cancelled ? 'cancelled' : `exited with code ${code ?? 'unknown'}`}`, 'sys')
          this.scheduleFlush()
        }
        resolve({ code, stdout, stderr, cancelled })
      }
      child.on('error', (error) => {
        stderr += `Could not start ${path.basename(file)}: ${error.message}`
        buffer?.add(`Could not start ${path.basename(file)}: ${error.message}`, 'sys')
        finish(null)
      })
      child.on('close', (code) => finish(code))
    })
    return {
      pid: child.pid ?? null,
      done,
      cancel: async () => {
        cancelled = true
        if (child.pid) await killTree(child.pid, true)
      }
    }
  }

  acquire(label: string): () => void {
    if (this.activeBuild) fail('conflict', `${this.activeBuild.record.targetName} is building. Wait for it or cancel it first.`)
    if (this.job) fail('conflict', `${this.job.label} is in progress. Wait for it to finish.`)
    const token = { label }
    this.job = token
    this.markDirty()
    return () => {
      if (this.job !== token) return
      this.job = null
      this.markDirty()
    }
  }

  async load(): Promise<void> {
    const [prefs, pins, builds] = await Promise.all([
      this.orca.storage.get('prefs'),
      this.orca.storage.get('pins'),
      this.orca.storage.get('builds')
    ])
    if (prefs && typeof prefs === 'object') this.prefs = { ...DEFAULT_PREFS, ...(prefs as Partial<Prefs>) }
    if (Array.isArray(pins)) this.pins = pins as PinnedEntry[]
    // A build still "running" in storage was cut off by a worker restart.
    if (Array.isArray(builds))
      this.builds = (builds as BuildRecord[]).map((b) => (b.status === 'running' ? { ...b, status: 'cancelled' } : b))
    this.markDirty()
  }

  // ---------------------------------------------------------------- settings and storage

  async setting<T>(key: string, fallback: T): Promise<T> {
    try {
      const value = await this.orca.settings.get(key)
      return value === undefined || value === null || value === '' ? fallback : (value as T)
    } catch {
      return fallback
    }
  }

  private async savePrefs(): Promise<Prefs> {
    await this.orca.storage.set('prefs', this.prefs)
    return this.prefs
  }

  private buffer(source: string): LogBuffer {
    let buffer = this.logs.get(source)
    if (!buffer) {
      buffer = new LogBuffer(5000, () => ++this.seq)
      this.logs.set(source, buffer)
    }
    return buffer
  }

  // ---------------------------------------------------------------- workspace and discovery

  private async resolveRoot(): Promise<{ root: string; id: string | null; name: string } | { problem: string }> {
    const override = (await this.setting<string>('rootOverride', '')).trim()
    const context = await this.orca.host.call('workspace.readContext')
    if (override) return { root: path.resolve(override), id: context?.workspaceId ?? null, name: path.basename(override) }
    if (!context) return { problem: 'Open a workspace in Orca to see its .NET projects.' }

    const { workspaces } = await this.orca.host.call('workspace.list')
    const byId = context.workspaceId ? workspaces.find((w) => w.id === context.workspaceId) : undefined
    const ws =
      byId ??
      workspaces.find((w) => w.name === context.displayName && (w.branch ?? '') === (context.branch ?? '')) ??
      workspaces.find((w) => w.name === context.displayName)
    if (!ws) return { problem: `Could not find the folder of workspace "${context.displayName}".` }
    if (ws.hostId && ws.hostId !== 'local')
      return { problem: `"${ws.name}" runs on ${ws.hostId}. Orca Dot Net runs dotnet on this machine only.` }
    return { root: ws.path, id: ws.id, name: ws.name }
  }

  async refresh(force = false): Promise<Snapshot> {
    const resolved = await this.resolveRoot()
    if ('problem' in resolved) {
      this.discovery = null
      return this.snapshot(resolved.problem)
    }
    const fresh =
      this.discovery &&
      normalizeId(this.discovery.root) === normalizeId(resolved.root) &&
      Date.now() - this.discovery.scannedAt < DISCOVERY_TTL_MS
    if (force || !fresh) {
      const before = this.discovery?.root
      this.discovery = await discover(resolved.root, { id: resolved.id, name: resolved.name })
      this.register(this.discovery)
      if (!before || normalizeId(before) !== normalizeId(resolved.root)) this.containers.reset()
      this.ports = await this.portInfo(resolved.root, resolved.name)
      if (this.discovery.projects.length) this.agent.touch()
    }
    return this.snapshot(this.discovery!.projects.length ? null : 'No .sln, .slnx or project files in this workspace.')
  }

  private register(d: Discovery): void {
    for (const project of d.projects)
      this.projects.set(project.id, { project, root: d.root, workspaceId: d.workspaceId, worktree: d.workspaceName })
  }

  private snapshot(problem: string | null): Snapshot {
    return { ...this.state(), discovery: this.discovery, problem, prefs: this.prefs, pins: this.pins, ports: this.discovery ? this.ports : null }
  }

  /** The port slot of a worktree; never fails (no workspace list means slot 0). */
  async portInfo(root: string, name?: string): Promise<PortInfo> {
    try {
      return await this.worktrees.portInfo(root, name)
    } catch {
      return { slot: 0, offset: 0, worktree: name ?? path.basename(root) }
    }
  }

  currentDiscovery(): Discovery | null {
    return this.discovery
  }

  discoveryOf(root: string): Discovery | null {
    if (this.discovery && normalizeId(this.discovery.root) === normalizeId(root)) return this.discovery
    return this.others.get(rootKey(root)) ?? null
  }

  /** Discovers a worktree (focused or not) and registers its projects so they can run and build. */
  async discoverRoot(root: string): Promise<Discovery> {
    if (this.discovery && normalizeId(this.discovery.root) === normalizeId(root)) {
      const snap = await this.refresh()
      if (!this.discovery?.projects.length) fail('unavailable', snap.problem ?? 'No .NET projects in this worktree.')
      return this.discovery
    }
    const cached = this.others.get(rootKey(root))
    if (cached && Date.now() - cached.scannedAt < DISCOVERY_TTL_MS) return cached
    let id: string | null = null
    let name = path.basename(root)
    try {
      const ws = (await this.orca.host.call('workspace.list')).workspaces.find((w) => normalizeId(w.path) === normalizeId(root))
      if (ws) {
        id = ws.id
        name = ws.name
      }
    } catch {
      // Keep the folder name.
    }
    const d = await discover(root, { id, name })
    if (!d.projects.length) fail('unavailable', `No .NET projects in ${root}.`)
    this.others.set(rootKey(root), d)
    this.register(d)
    return d
  }

  allRuns(): RunInfo[] {
    return [...this.runs.values()].map((r) => r.info)
  }

  buildHistory(): BuildRecord[] {
    return this.activeBuild ? [this.activeBuild.record, ...this.builds] : this.builds
  }

  currentDiagnostics(): { items: Diagnostic[]; from: string | null } {
    return { items: this.diagnostics, from: this.diagnosticsFrom }
  }

  prefsNow(): Prefs {
    return this.prefs
  }

  logLines(source: string, lines: number): string[] {
    return this.logTail(source, lines).map((l) => l.text)
  }

  log(message: string): void {
    try {
      this.orca.log(message)
    } catch {
      // Logging is best effort.
    }
  }

  state(): DotnetState {
    return {
      runs: [...this.runs.values()].map((r) => r.info),
      builds: this.activeBuild ? [this.activeBuild.record, ...this.builds] : this.builds,
      diagnostics: this.diagnostics,
      diagnosticsFrom: this.diagnosticsFrom,
      job: this.job?.label ?? null
    }
  }

  private known(projectId: string): { project: ProjectInfo; root: string; workspaceId: string | null; worktree: string } {
    const entry = this.projects.get(projectId)
    if (!entry) fail('invalid_params', 'Unknown project. Refresh the panel and try again.')
    return entry
  }

  // ---------------------------------------------------------------- posting to panels

  private markDirty(): void {
    this.dirty = true
    this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.disposed) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, 200)
  }

  private flush(): void {
    if (this.dirty) {
      this.dirty = false
      this.orca.panels.post('dotnet.state', this.state())
      void this.updateStatusBar()
      this.agent.touch()
    }
    const batches: { source: string; lines: LogLine[] }[] = []
    let budget = POST_BUDGET_BYTES
    for (const [source, buffer] of this.logs) {
      let lines = buffer.drain()
      if (!lines.length) continue
      // Keep the newest lines when a burst exceeds what one post may carry.
      const out: LogLine[] = []
      for (let i = lines.length - 1; i >= 0 && budget > 0; i--) {
        budget -= lines[i].text.length + 80
        out.unshift(lines[i])
      }
      lines = out
      batches.push({ source, lines })
      if (budget <= 0) break
    }
    if (batches.length) this.orca.panels.post('dotnet.logs', { batches })
  }

  private async updateStatusBar(): Promise<void> {
    const runs = [...this.runs.values()].map((r) => r.info)
    const live = runs.filter((r) => LIVE_STATUSES.includes(r.status))
    const crashed = runs.filter((r) => r.status === 'crashed')
    const lastBuild = this.builds[0]
    let item: { text: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'; icon: 'hammer' | 'play' | 'error' | 'warning' | 'blocks' }
    if (this.activeBuild) item = { text: `Orca Dot Net: ${this.activeBuild.record.action}…`, tone: 'accent', icon: 'hammer' }
    else if (this.job) item = { text: `Orca Dot Net: ${this.job.label}…`, tone: 'accent', icon: 'hammer' }
    else if (crashed.length) item = { text: `Orca Dot Net: ${crashed.length} crashed`, tone: 'danger', icon: 'error' }
    else if (live.length) item = { text: `Orca Dot Net: ${live.length} running`, tone: 'success', icon: 'play' }
    else if (lastBuild?.status === 'failed')
      item = { text: `Orca Dot Net: build failed (${lastBuild.errors})`, tone: 'warning', icon: 'warning' }
    else item = { text: 'Orca Dot Net', tone: 'neutral', icon: 'blocks' }
    const tooltip =
      [...live.map((r) => `${r.projectName}${r.worktree && r.worktree !== this.discovery?.workspaceName ? ` [${r.worktree}]` : ''}: ${r.status}${r.pid ? ` (pid ${r.pid})` : ''}${r.portOffset ? ` ports +${r.portOffset}` : ''}`),
        ...crashed.map((r) => `${r.projectName}: crashed (exit ${r.exitCode ?? '?'})`)].join('\n') ||
      'Orca Dot Net: no .NET projects running'
    const key = JSON.stringify([item, tooltip])
    if (key === this.lastStatusBar) return
    this.lastStatusBar = key
    try {
      await this.orca.host.call('statusBar.update', { id: 'status', ...item, tooltip, visible: true })
    } catch {
      // Not in the desktop app, or no status bar: nothing to show.
    }
  }

  private async notify(title: string, body: string): Promise<void> {
    try {
      await this.orca.host.call('notifications.show', { title, body })
    } catch {
      // Notifications are a nicety.
    }
  }

  // ---------------------------------------------------------------- runs

  /**
   * The dotnet run (or watch) command. With a port offset (a worktree that is not the main checkout)
   * the launch profile is applied by Orca Dot Net instead of dotnet: its variables and URLs, with every
   * local port shifted, go into the environment, so Aspire's dashboard and OTLP ports move too.
   */
  private runArgs(project: ProjectInfo, profile: string | null, watch: boolean, offset: number): { args: string[]; env?: Record<string, string> } {
    const args = watch ? ['watch', 'run', '--project', project.id] : ['run', '--project', project.id]
    args.push('-c', this.prefs.configuration)
    if (this.prefs.runtime.trim()) args.push('-r', this.prefs.runtime.trim())
    if (!watch) args.push('--property:GenerateFullPaths=true')
    const lp = profile ? project.launchProfiles.find((p) => p.name === profile) : undefined
    if (offset && lp) {
      args.push('--no-launch-profile')
      const env: Record<string, string> = { ...shiftEnv(lp.environmentVariables, offset), DOTNET_LAUNCH_PROFILE: lp.name }
      if (lp.applicationUrl) env.ASPNETCORE_URLS = shiftUrls(lp.applicationUrl, offset)
      if (lp.commandLineArgs) args.push('--', ...splitArgs(lp.commandLineArgs))
      return { args, env }
    }
    if (profile) args.push('--launch-profile', profile)
    // No profile: ASP.NET Core's default port, moved for this worktree.
    if (offset && ['web', 'blazor'].includes(project.kind)) return { args, env: { ASPNETCORE_URLS: `http://localhost:${5000 + offset}` } }
    return { args }
  }

  private chooseProfile(project: ProjectInfo, requested: string | null | undefined): string | null {
    if (requested !== undefined) return requested || null
    const saved = this.prefs.profileByProject[project.relPath]
    if (saved && project.launchProfiles.some((p) => p.name === saved && p.runnable)) return saved
    return project.launchProfiles.find((p) => p.runnable)?.name ?? null
  }

  /**
   * Starts a project. `openBrowser`: a person started it, so a web app opens in the default
   * browser once it listens (the `openBrowserOnStart` setting); restarts and agents pass false.
   */
  async start(projectId: string, requestedProfile?: string | null, requestedWatch?: boolean, openBrowser = true): Promise<RunInfo> {
    const { project, root, workspaceId, worktree } = this.known(projectId)
    // Before the checks: nothing may await between "not running" and registering the run.
    const browserSetting = BROWSER_KINDS.has(project.kind) && (await this.setting('openBrowserOnStart', true))
    const { offset } = await this.portInfo(root, worktree)
    const existing = this.runs.get(projectId)
    if (existing && LIVE_STATUSES.includes(existing.info.status)) return existing.info
    if (!project.runnable) fail('invalid_params', `${project.name} is a ${project.kind} project and cannot be run.`)
    if (project.kind === 'maui') return this.startMaui(project, root, workspaceId, worktree)

    const profile = this.chooseProfile(project, requestedProfile)
    const watch = requestedWatch ?? this.prefs.watchByProject[project.relPath] ?? false
    const { args, env } = this.runArgs(project, profile, watch, offset)
    const command = commandLine(args)
    const buffer = this.buffer(projectId)
    buffer.add(`── ${new Date().toLocaleTimeString()} ${command}`, 'sys')
    if (offset && env) buffer.add(`── worktree ports +${offset}: ${env.ASPNETCORE_URLS ?? 'launch profile URLs shifted'}`, 'sys')

    // Orca Dot Net opens the browser itself: keep dotnet watch (launchBrowser) from opening a second one.
    const spawnEnv = watch && browserSetting ? { ...env, DOTNET_WATCH_SUPPRESS_LAUNCH_BROWSER: '1' } : env
    const launchUrl = project.launchProfiles.find((p) => p.name === profile)?.launchUrl
    const child = spawnDotnet(args, path.dirname(project.id), spawnEnv)
    let resolveExit!: () => void
    const run: Run = {
      info: {
        projectId,
        projectName: project.name,
        root,
        status: 'building',
        pid: child.pid ?? null,
        startedAt: Date.now(),
        readyAt: null,
        endedAt: null,
        exitCode: null,
        profile,
        watch,
        configuration: this.prefs.configuration,
        runtime: this.prefs.runtime,
        urls: [],
        lastError: null,
        command,
        dashboardUrl: null,
        portOffset: offset,
        worktree
      },
      child,
      stopRequested: false,
      exited: new Promise<void>((resolve) => (resolveExit = resolve)),
      diagnostics: new DiagnosticCollector(),
      browser:
        browserSetting && openBrowser
          ? { target: project.kind === 'aspire' ? 'dashboard' : 'app', ...(launchUrl ? { launchUrl } : {}), timer: null, opened: false }
          : null
    }
    this.runs.set(projectId, run)
    this.attach(run, child, buffer, project, workspaceId, resolveExit)
    return run.info
  }

  /**
   * Starts a MAUI app on the framework and device picked for it: device platforms build, deploy
   * and launch (`dotnet build -t:Run`), then an Android app's logcat is followed until it ends;
   * Windows runs through `dotnet run` like any app.
   */
  private async startMaui(project: ProjectInfo, root: string, workspaceId: string | null, worktree: string): Promise<RunInfo> {
    if (this.preparing.has(project.id)) fail('conflict', `${project.name} is already starting.`)
    const buffer = this.buffer(project.id)
    const log = (text: string): void => {
      buffer.add(text, 'sys')
      this.scheduleFlush()
    }
    this.preparing.add(project.id)
    let plan: MauiPlan
    try {
      plan = await this.maui.plan(project, this.prefs.configuration, log)
    } finally {
      this.preparing.delete(project.id)
    }
    const existing = this.runs.get(project.id)
    if (existing && LIVE_STATUSES.includes(existing.info.status)) return existing.info

    const command = commandLine(plan.args)
    buffer.add(`── ${new Date().toLocaleTimeString()} ${command}`, 'sys')
    buffer.add(`── target: ${plan.target}`, 'sys')
    const child = spawnDotnet(plan.args, path.dirname(project.id))
    let resolveExit!: () => void
    const run: Run = {
      info: {
        projectId: project.id,
        projectName: project.name,
        root,
        status: 'building',
        pid: child.pid ?? null,
        startedAt: Date.now(),
        readyAt: null,
        endedAt: null,
        exitCode: null,
        profile: null,
        watch: false,
        configuration: this.prefs.configuration,
        runtime: '',
        urls: [],
        lastError: null,
        command,
        dashboardUrl: null,
        portOffset: 0,
        worktree,
        target: plan.target
      },
      child,
      stopRequested: false,
      exited: new Promise<void>((resolve) => (resolveExit = resolve)),
      diagnostics: new DiagnosticCollector(),
      browser: null,
      deployOnly: plan.deployOnly,
      appWatch: !plan.deployOnly,
      follow: plan.follow
    }
    this.runs.set(project.id, run)
    this.attach(run, child, buffer, project, workspaceId, resolveExit)
    if (run.appWatch) void this.watchAppStart(run, root)
    return run.info
  }

  /**
   * A Windows MAUI app writes nothing to the console, so output never says it is up: it is
   * running once its own executable shows up below `dotnet run`.
   */
  private async watchAppStart(run: Run, root: string): Promise<void> {
    const end = Date.now() + 10 * 60_000
    while (!this.disposed && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 3000))
      if (!run.child || !run.info.pid || run.info.status !== 'building') return
      try {
        const app = descendants(await listDotnetProcesses([path.resolve(root)]), run.info.pid).find((p) => !p.buildServer && /\.exe$/i.test(p.name) && !/^dotnet\.exe$/i.test(p.name))
        if (app) {
          this.buffer(run.info.projectId).add(`── ${app.name} started (pid ${app.pid})`, 'sys')
          return this.setReady(run)
        }
      } catch {
        // Try again on the next round.
      }
    }
  }

  /** Streams a run's process into its log, and settles its status when it ends. */
  private attach(run: Run, child: ChildProcess, buffer: LogBuffer, project: ProjectInfo, workspaceId: string | null, resolveExit: () => void): void {
    const onLines = (lines: string[], stream: 'out' | 'err'): void => {
      for (const raw of lines) {
        for (const line of buffer.add(raw, stream)) this.observeRunLine(run, line)
        run.diagnostics.add(raw)
      }
      this.scheduleFlush()
    }
    const out = new LineSplitter()
    const err = new LineSplitter()
    child.stdout?.on('data', (chunk) => onLines(out.push(chunk), 'out'))
    child.stderr?.on('data', (chunk) => onLines(err.push(chunk), 'err'))
    child.on('error', (error) => {
      buffer.add(`Could not start dotnet: ${error.message}`, 'sys')
      run.info.lastError = error.message
    })
    const finish = (code: number | null, note = ''): void => {
      run.child = null
      run.following = null
      if (run.browser?.timer) clearTimeout(run.browser.timer)
      run.info.endedAt = Date.now()
      run.info.exitCode = code
      run.info.status = run.stopRequested ? 'stopped' : code === 0 ? 'exited' : 'crashed'
      buffer.add(note || `── exited with code ${code ?? 'unknown'}${run.stopRequested ? ' (stopped)' : ''}`, 'sys')
      if (run.diagnostics.errors > 0) {
        this.diagnostics = sortDiagnostics(run.diagnostics.items)
        this.diagnosticsFrom = `run: ${project.name}`
      }
      if (run.info.status === 'crashed') {
        void this.notifyCrash(run.info)
        void this.agent.crashed(run.info, workspaceId)
      }
      this.markDirty()
      resolveExit()
    }
    child.on('close', (code) => {
      onLines(out.flush(), 'out')
      onLines(err.flush(), 'err')
      run.child = null
      if (code === 0 && run.deployOnly && !run.stopRequested) {
        if (run.follow) return void this.followApp(run, run.follow, buffer, finish)
        return finish(0, `── deployed and started on ${run.info.target ?? 'the device'}`)
      }
      finish(code)
    })
    this.markDirty()
  }

  /** After an Android deploy: the run stays up while the app runs, showing its logcat. */
  private async followApp(run: Run, target: NonNullable<MauiPlan['follow']>, buffer: LogBuffer, finish: (code: number | null, note?: string) => void): Promise<void> {
    run.following = 'starting'
    this.setReady(run)
    const log = (text: string): void => {
      buffer.add(text, 'sys')
      this.scheduleFlush()
    }
    const onLine = (raw: string, stream: 'out' | 'err'): void => {
      for (const line of buffer.add(raw, stream)) this.observeRunLine(run, line)
      this.scheduleFlush()
    }
    let follow: Follow | null = null
    try {
      follow = await this.maui.follow(target, onLine, log, () => run.stopRequested)
    } catch (error) {
      log(`── could not follow the app: ${(error as Error).message}`)
    }
    if (!follow) return finish(0, run.stopRequested ? '── stopped' : `── deployed and started on ${run.info.target ?? 'the device'}`)
    run.following = follow
    run.info.pid = follow.handle.pid
    this.markDirty()
    await follow.handle.done
    finish(0, run.stopRequested ? '── stopped the app on the device' : '── the app ended')
  }

  private async notifyCrash(info: RunInfo): Promise<void> {
    if (!(await this.setting('notifyOnCrash', true))) return
    const stage = info.status === 'waiting' ? 'crashed (dotnet watch is waiting for a change)' : info.readyAt ? 'crashed' : 'failed to start'
    await this.notify(`${info.projectName} ${stage}`, info.lastError ?? `Exit code ${info.exitCode}`)
  }

  private observeRunLine(run: Run, line: LogLine): void {
    const info = run.info
    const listening = LISTENING.exec(line.text)
    if (listening && !info.urls.includes(listening[1])) {
      info.urls.push(listening[1])
      this.markDirty()
    }
    const dashboard = DASHBOARD.exec(line.text)
    if (dashboard && info.dashboardUrl !== dashboard[1]) {
      info.dashboardUrl = dashboard[1]
      this.markDirty()
    }
    if ((line.level === 'error' || line.level === 'critical') && !info.lastError && !line.cont) {
      info.lastError = line.text.slice(0, 300)
      this.markDirty()
    }
    if (line.stream === 'sys' || run.deployOnly || run.appWatch) return
    this.observeBrowser(run, line.text)
    if (/^dotnet watch\b/.test(line.text)) {
      // The watcher outlives the app: an exit means waiting for a file change, not ended.
      const exited = /exited with (?:error |exit )?code (-?\d+)/i.exec(line.text)
      if (exited) {
        info.exitCode = Number(exited[1])
        info.readyAt = null
        this.setStatus(run, 'waiting')
        if (info.exitCode !== 0) void this.notifyCrash(info)
      } else if (/Waiting for/i.test(line.text)) {
        // "Waiting for a file to change before restarting": still waiting, nothing to do.
      } else if (/\b(Building|Restarting|File changed)\b/i.test(line.text) && info.status !== 'building') {
        info.lastError = null
        info.exitCode = null
        this.setStatus(run, 'building')
      } else if (/\bStarted\b/.test(line.text) && info.status === 'building') this.setReady(run)
      return
    }
    if (info.status !== 'building') return
    if (READY.test(line.text) || (line.text.trim() && !line.cont && !BUILDISH.test(line.text))) this.setReady(run)
  }

  /**
   * Opens the browser once per start. Kestrel logs one "Now listening on" line per binding, so the
   * app's page opens at "Application started." (or shortly after the first URL if that never comes),
   * when every binding is known; an Aspire host opens its dashboard login link as soon as it is logged.
   */
  private observeBrowser(run: Run, text: string): void {
    const b = run.browser
    if (!b || b.opened) return
    if (b.target === 'dashboard') {
      if (run.info.dashboardUrl) this.openBrowser(run)
      return
    }
    if (!run.info.urls.length) return
    if (/Application started\./i.test(text)) this.openBrowser(run)
    else b.timer ??= setTimeout(() => this.openBrowser(run), 1500)
  }

  private openBrowser(run: Run): void {
    const b = run.browser
    if (!b || b.opened || !run.child) return
    if (b.timer) clearTimeout(b.timer)
    b.timer = null
    const url = b.target === 'dashboard' ? run.info.dashboardUrl : run.info.urls[0] ? browserUrl(run.info.urls[0], b.launchUrl) : null
    if (!url) return
    b.opened = true
    this.buffer(run.info.projectId).add(`── opening ${url} in the default browser`, 'sys')
    this.scheduleFlush()
    openInDefaultBrowser(url)
  }

  private setStatus(run: Run, status: RunInfo['status']): void {
    run.info.status = status
    this.markDirty()
  }

  private setReady(run: Run): void {
    run.info.status = 'running'
    run.info.readyAt ??= Date.now()
    this.markDirty()
  }

  async stop(projectId: string): Promise<boolean> {
    const run = this.runs.get(projectId)
    if (run?.following) {
      // A deployed Android app: end it on the device, then its logcat.
      run.stopRequested = true
      this.setStatus(run, 'stopping')
      const follow = run.following
      if (follow !== 'starting') {
        await follow.stopApp().catch(() => undefined)
        await follow.handle.cancel()
      }
      await Promise.race([run.exited, new Promise((r) => setTimeout(r, 10000))])
      return true
    }
    if (!run?.child || run.info.pid === null) return false
    run.stopRequested = true
    this.setStatus(run, 'stopping')
    const pid = run.info.pid
    if (isWindows) await killTree(pid, true)
    else {
      await killTree(pid, false)
      const timer = setTimeout(() => void killTree(pid, true), 5000)
      await run.exited
      clearTimeout(timer)
    }
    await Promise.race([run.exited, new Promise((r) => setTimeout(r, 10000))])
    return true
  }

  async restart(projectId: string): Promise<RunInfo> {
    const run = this.runs.get(projectId)
    const profile = run?.info.profile
    const watch = run?.info.watch
    if (run?.child || run?.following) await this.stop(projectId)
    // The app's page is already open from the first start: refresh it rather than add a tab.
    return this.start(projectId, profile, watch, false)
  }

  async stopAll(root?: string): Promise<number> {
    const targets = [...this.runs.values()].filter(
      (r) => (r.child || r.following) && (!root || normalizeId(r.info.root) === normalizeId(root))
    )
    await Promise.all(targets.map((r) => this.stop(r.info.projectId)))
    return targets.length
  }

  clearEnded(): number {
    let removed = 0
    for (const [id, run] of this.runs)
      if (!run.child && !run.following) {
        this.runs.delete(id)
        removed++
      }
    this.markDirty()
    return removed
  }

  async runInTerminal(projectId: string, requestedProfile?: string | null, requestedWatch?: boolean) {
    const { project, workspaceId, root, worktree } = this.known(projectId)
    if (!workspaceId) fail('unavailable', 'This project is not in an Orca workspace.')
    if (project.kind === 'maui') {
      // The picked framework and device; an emulator that is not running is left to adb.
      const plan = await this.maui.plan(project, this.prefs.configuration, () => undefined, false)
      return this.orca.host.call('terminal.create', { workspaceId, title: `${project.name} (${plan.target})`, command: this.terminalLine(plan.args) })
    }
    const profile = this.chooseProfile(project, requestedProfile)
    const watch = requestedWatch ?? this.prefs.watchByProject[project.relPath] ?? false
    const { offset } = await this.portInfo(root, worktree)
    // A terminal cannot take environment variables portably: move the ports with --urls instead.
    const args = this.runArgs(project, profile, watch, 0).args
    const url = project.launchProfiles.find((p) => p.name === profile)?.applicationUrl
    if (offset && url) args.push('--', '--urls', shiftUrls(url, offset))
    const command = this.terminalLine(args)
    return this.orca.host.call('terminal.create', { workspaceId, title: `${project.name}${watch ? ' (watch)' : ''}`, command })
  }

  /** A dotnet command line for `terminal.create`; repository values a shell could interpret are refused. */
  private terminalLine(args: string[]): string {
    try {
      return terminalCommand(args)
    } catch (error) {
      fail('invalid_params', `${(error as Error).message} Rename it in launchSettings.json or the project, or use Run instead.`)
    }
  }

  private currentProjectsByRel(relPaths: string[]): ProjectInfo[] {
    const projects = this.discovery?.projects ?? []
    return relPaths
      .map((rel) => projects.find((p) => p.relPath === rel))
      .filter((p): p is ProjectInfo => !!p && p.runnable)
  }

  async startMany(relPaths: string[]): Promise<number> {
    const projects = this.currentProjectsByRel(relPaths)
    // Started one after another: parallel builds of shared projects fight over obj/ folders.
    for (const project of projects) {
      await this.start(project.id)
      await new Promise((r) => setTimeout(r, 1500))
    }
    return projects.length
  }

  async stopMany(relPaths: string[]): Promise<number> {
    const projects = this.currentProjectsByRel(relPaths)
    await Promise.all(projects.map((p) => this.stop(p.id)))
    return projects.length
  }

  // ---------------------------------------------------------------- prefs

  async setPrefs(patch: Partial<Prefs>): Promise<Prefs> {
    const next = { ...this.prefs }
    if (patch.configuration === 'Debug' || patch.configuration === 'Release') next.configuration = patch.configuration
    if (typeof patch.runtime === 'string') next.runtime = patch.runtime.trim()
    if (patch.profileByProject) next.profileByProject = { ...next.profileByProject, ...patch.profileByProject }
    if (patch.watchByProject) next.watchByProject = { ...next.watchByProject, ...patch.watchByProject }
    if (Array.isArray(patch.favorites)) next.favorites = patch.favorites
    if (Array.isArray(patch.startup)) next.startup = patch.startup
    for (const key of ['efProject', 'efStartup', 'efContext', 'httpEnv'] as const)
      if (typeof patch[key] === 'string') next[key] = patch[key].trim()
    if (typeof patch.coverage === 'boolean') next.coverage = patch.coverage
    if (typeof patch.worktreePorts === 'boolean') next.worktreePorts = patch.worktreePorts
    if (typeof patch.portStep === 'number' && Number.isFinite(patch.portStep))
      next.portStep = Math.min(Math.max(Math.round(patch.portStep), 1), 1000)
    if (patch.mauiFramework && typeof patch.mauiFramework === 'object') next.mauiFramework = { ...next.mauiFramework, ...patch.mauiFramework }
    for (const key of ['androidDevice', 'appleDevice'] as const) if (typeof patch[key] === 'string') next[key] = patch[key].trim()
    for (const key of ['mauiUnpackaged', 'mauiLogcat'] as const) if (typeof patch[key] === 'boolean') next[key] = patch[key]
    if (Array.isArray(patch.adbRecent)) next.adbRecent = patch.adbRecent.filter((e): e is string => typeof e === 'string' && !!e.trim()).slice(0, 8)
    const portsChanged = next.worktreePorts !== this.prefs.worktreePorts || next.portStep !== this.prefs.portStep
    this.prefs = next
    if (portsChanged && this.discovery) this.ports = await this.portInfo(this.discovery.root, this.discovery.workspaceName)
    return this.savePrefs()
  }

  async toggle(list: 'favorites' | 'startup', relPath: string): Promise<Prefs> {
    const current = this.prefs[list]
    this.prefs = {
      ...this.prefs,
      [list]: current.includes(relPath) ? current.filter((p) => p !== relPath) : [...current, relPath]
    }
    return this.savePrefs()
  }

  async saveGroup(name: string, projects: string[]): Promise<Prefs> {
    const trimmed = name.trim()
    if (!trimmed) fail('invalid_params', 'Give the group a name.')
    if (!projects.length) fail('invalid_params', 'Pick at least one project for the group.')
    const groups = this.prefs.groups.filter((g) => g.name !== trimmed)
    this.prefs = { ...this.prefs, groups: [...groups, { name: trimmed, projects }] }
    return this.savePrefs()
  }

  async deleteGroup(name: string): Promise<Prefs> {
    this.prefs = { ...this.prefs, groups: this.prefs.groups.filter((g) => g.name !== name) }
    return this.savePrefs()
  }

  group(name: string): string[] {
    const group = this.prefs.groups.find((g) => g.name === name)
    if (!group) fail('invalid_params', `No group named "${name}".`)
    return group.projects
  }

  // ---------------------------------------------------------------- builds

  private buildArgs(action: BuildAction, target: string): string[] {
    const cfg = ['-c', this.prefs.configuration]
    const rid = this.prefs.runtime ? ['-r', this.prefs.runtime] : []
    switch (action) {
      case 'build':
        return ['build', target, ...cfg, ...rid, '-nologo', '--property:GenerateFullPaths=true']
      case 'rebuild':
        return ['build', target, ...cfg, ...rid, '--no-incremental', '-nologo', '--property:GenerateFullPaths=true']
      case 'clean':
        return ['clean', target, ...cfg, ...rid, '-nologo']
      case 'restore':
        return ['restore', target, ...rid]
      case 'format-check':
        return ['format', target, '--verify-no-changes']
      case 'format-fix':
        return ['format', target]
    }
  }

  async build(target: string, action: BuildAction, inRoot?: string): Promise<BuildRecord> {
    if (this.activeBuild) fail('conflict', 'A build is already running. Cancel it first.')
    if (this.job) fail('conflict', `${this.job.label} is in progress. Wait for it to finish.`)
    const root = inRoot ?? this.discovery?.root ?? path.dirname(target)
    const args = this.buildArgs(action, target)
    const command = commandLine(args)
    const buffer = this.buffer(BUILD_SOURCE)
    buffer.clear()
    buffer.add(`── ${new Date().toLocaleTimeString()} ${command}`, 'sys')

    const record: BuildRecord = {
      id: `b${Date.now()}`,
      root,
      target,
      targetName: path.basename(target),
      action,
      configuration: this.prefs.configuration,
      startedAt: Date.now(),
      durationMs: null,
      status: 'running',
      errors: 0,
      warnings: 0,
      command
    }
    const collector = new DiagnosticCollector()
    this.diagnostics = []
    this.diagnosticsFrom = record.id
    const child = spawnDotnet(args, root)
    const active: ActiveBuild = { record, child, cancelled: false }
    this.activeBuild = active

    const onLines = (lines: string[], stream: 'out' | 'err'): void => {
      let found = false
      for (const raw of lines) {
        buffer.add(raw, stream)
        if (collector.add(raw)) found = true
      }
      if (found) {
        record.errors = collector.errors
        record.warnings = collector.warnings
        this.diagnostics = sortDiagnostics(collector.items)
        this.markDirty()
      }
      this.scheduleFlush()
    }
    const out = new LineSplitter()
    const err = new LineSplitter()
    child.stdout?.on('data', (chunk) => onLines(out.push(chunk), 'out'))
    child.stderr?.on('data', (chunk) => onLines(err.push(chunk), 'err'))
    child.on('error', (error) => buffer.add(`Could not start dotnet: ${error.message}`, 'sys'))
    child.on('close', (code) => {
      onLines(out.flush(), 'out')
      onLines(err.flush(), 'err')
      record.durationMs = Date.now() - record.startedAt
      record.status = active.cancelled ? 'cancelled' : code === 0 ? 'succeeded' : 'failed'
      record.errors = collector.errors
      record.warnings = collector.warnings
      buffer.add(`── ${record.status} in ${(record.durationMs / 1000).toFixed(1)}s (exit code ${code ?? '?'})`, 'sys')
      this.diagnostics = sortDiagnostics(collector.items)
      this.activeBuild = null
      this.builds = [record, ...this.builds].slice(0, MAX_BUILD_HISTORY)
      void this.orca.storage.set('builds', this.builds)
      this.markDirty()
    })
    this.markDirty()
    return record
  }

  /** Resolves with the build record once that build has finished. */
  async waitBuild(id: string): Promise<BuildRecord> {
    for (;;) {
      const done = this.builds.find((b) => b.id === id)
      if (done) return done
      if (!this.activeBuild || this.activeBuild.record.id !== id) fail('action_failed', 'The build is no longer known.')
      await new Promise((r) => setTimeout(r, 300))
    }
  }

  /** Waits until a run is up (or has ended), at most two minutes. */
  async waitReady(projectId: string, since: number, ms = 120_000): Promise<RunInfo> {
    const end = Date.now() + ms
    for (;;) {
      const info = this.runs.get(projectId)?.info
      if (!info) fail('action_failed', 'The run is no longer known.')
      if (info.startedAt >= since && !['building', 'stopping'].includes(info.status)) return info
      if (Date.now() > end) return info
      await new Promise((r) => setTimeout(r, 300))
    }
  }

  async cancelBuild(): Promise<boolean> {
    if (!this.activeBuild) return false
    this.activeBuild.cancelled = true
    if (this.activeBuild.child.pid) await killTree(this.activeBuild.child.pid, true)
    return true
  }

  // ---------------------------------------------------------------- logs, pins, agents

  logTail(source: string, limit = 1000): LogLine[] {
    return this.logs.get(source)?.tail(Math.min(Math.max(limit, 1), 5000)) ?? []
  }

  clearLogs(source: string): void {
    this.logs.get(source)?.clear()
  }

  entryText(source: string, seq: number): string {
    const lines = this.logs.get(source)?.entry(seq) ?? []
    if (!lines.length) fail('invalid_params', 'That log line is no longer in the buffer.')
    return lines.map((l) => (l.category && !l.cont && !l.text.includes(l.category) ? `[${l.category}] ${l.text}` : l.text)).join('\n')
  }

  async pin(source: string, seq: number): Promise<PinnedEntry[]> {
    if (this.pins.some((p) => p.source === source && p.seq === seq)) return this.pins
    const head = this.logs.get(source)?.entry(seq)[0]
    const entry: PinnedEntry = {
      source,
      seq: head?.seq ?? seq,
      at: head?.at ?? Date.now(),
      level: head?.level ?? 'none',
      text: this.entryText(source, seq)
    }
    this.pins = [entry, ...this.pins].slice(0, MAX_PINS)
    await this.orca.storage.set('pins', this.pins)
    this.orca.panels.post('dotnet.pins', { pins: this.pins })
    return this.pins
  }

  async unpin(source: string, seq: number): Promise<PinnedEntry[]> {
    this.pins = this.pins.filter((p) => !(p.source === source && p.seq === seq))
    await this.orca.storage.set('pins', this.pins)
    this.orca.panels.post('dotnet.pins', { pins: this.pins })
    return this.pins
  }

  private sourceLabel(source: string): string {
    if (source === BUILD_SOURCE) return 'the build'
    return this.projects.get(source)?.project.name ?? path.basename(source)
  }

  /** Types `body` into the focused workspace's agent, without pressing Enter unless set. */
  async sendToAgent(body: string, workspaceId?: string | null): Promise<SendResult> {
    let agents
    try {
      agents = (await this.orca.host.call('agents.list', workspaceId ? { workspaceId } : undefined)).agents
    } catch (error) {
      return { sent: false, agent: null, reason: (error as Error).message }
    }
    const candidates = agents.filter((a) => a.terminalId)
    // Prefer an agent that is waiting for input over one in the middle of a turn.
    const agent = candidates.find((a) => a.state !== 'working') ?? candidates[0]
    if (!agent?.terminalId)
      return { sent: false, agent: null, reason: 'No agent is running in this workspace. Start Claude or Codex first.' }
    const submit = await this.setting('sendToAgentSubmit', false)
    const result = await this.orca.host.call('terminal.sendText', {
      terminalId: agent.terminalId,
      text: bracketedPaste(body),
      enter: submit
    })
    return { sent: result.accepted, agent: agent.title ?? agent.agent ?? 'agent' }
  }

  async sendEntryToAgent(source: string, seq: number) {
    const text = this.entryText(source, seq)
    const location = findLocation(text)
    const intro =
      source === BUILD_SOURCE
        ? 'The .NET build reported this error.'
        : `The .NET project ${this.sourceLabel(source)} logged this error while running.`
    const body = `${intro} Please find the cause and fix it.${location ? ` It points at ${location.file}:${location.line}.` : ''}\n\n\`\`\`\n${text}\n\`\`\`\n`
    return this.sendToAgent(body)
  }

  async sendDiagnosticsToAgent() {
    const errors = this.diagnostics.filter((d) => d.severity === 'error').slice(0, 25)
    if (!errors.length) return { sent: false, agent: null, reason: 'There are no build errors to send.' }
    const lines = errors.map((d) => `${d.file ?? d.project ?? ''}${d.line ? `(${d.line},${d.column ?? 1})` : ''}: ${d.code}: ${d.message}`)
    const total = this.diagnostics.filter((d) => d.severity === 'error').length
    const body = `The .NET build failed with ${total} error${total === 1 ? '' : 's'}${total > errors.length ? ` (first ${errors.length} shown)` : ''}. Please fix them:\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`
    return this.sendToAgent(body)
  }

  async openFile(file: string): Promise<boolean> {
    const workspaceId = this.discovery?.workspaceId
    if (!workspaceId) fail('unavailable', 'Open the workspace in Orca first.')
    const root = this.discovery!.root
    const rel = path.relative(root, file)
    const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel)
    await this.orca.host.call('editor.open', { workspaceId, path: inside ? rel.split(path.sep).join('/') : file })
    return true
  }

  /** One folder of a known worktree, for the Solution Explorer. */
  async listFiles(dir: string): Promise<{ entries: FileEntry[]; truncated: boolean }> {
    const roots = [this.discovery?.root, ...[...this.others.values()].map((d) => d.root)].filter((r): r is string => !!r)
    const full = path.resolve(dir)
    const inside = roots.some((r) => {
      const rel = path.relative(r, full)
      return !rel.startsWith('..') && !path.isAbsolute(rel)
    })
    if (!inside) fail('invalid_params', 'That folder is not in the workspace.')
    let entries
    try {
      entries = await readdir(full, { withFileTypes: true })
    } catch (error) {
      fail('invalid_params', `Could not read ${full}: ${(error as Error).message}`)
    }
    const out: FileEntry[] = entries
      .filter((e) => !HIDDEN_ENTRIES.has(e.name.toLowerCase()) && (e.isDirectory() || e.isFile()))
      .map((e) => ({ name: e.name, path: path.join(full, e.name), dir: e.isDirectory() }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    return { entries: out.slice(0, MAX_LISTED_FILES), truncated: out.length > MAX_LISTED_FILES }
  }

  // ---------------------------------------------------------------- processes and ports

  async orphanProcesses() {
    const roots = [...new Set([...this.projects.values()].map((p) => p.root))]
    const all = await listDotnetProcesses(roots)
    // Ours: every process we started, and everything below them.
    const ours = new Set<number>([process.pid])
    for (const run of this.runs.values()) if (run.child && run.info.pid) ours.add(run.info.pid)
    if (this.activeBuild?.child.pid) ours.add(this.activeBuild.child.pid)
    let grew = true
    while (grew) {
      grew = false
      for (const p of all)
        if (!ours.has(p.pid) && ours.has(p.ppid)) {
          ours.add(p.pid)
          grew = true
        }
    }
    return all.filter((p) => !ours.has(p.pid)).sort((a, b) => Number(a.buildServer) - Number(b.buildServer) || a.pid - b.pid)
  }

  async killPid(pid: number): Promise<{ ok: boolean; message: string }> {
    if (!Number.isInteger(pid) || pid <= 0) fail('invalid_params', 'Not a process id.')
    if (pid === process.pid) fail('invalid_params', 'That is the Orca Dot Net worker itself.')
    const ok = await killTree(pid, true)
    return { ok, message: ok ? `Stopped process ${pid}.` : `Could not stop process ${pid}.` }
  }

  async freePort(port: number): Promise<{ pids: number[]; message: string }> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail('invalid_params', 'Ports run from 1 to 65535.')
    const pids = (await pidsOnPort(port)).filter((p) => p !== process.pid)
    if (!pids.length) return { pids, message: `Nothing is listening on port ${port}.` }
    // A run of ours holding the port is stopped the normal way so its status reads "stopped".
    for (const run of this.runs.values())
      if (run.child && run.info.urls.some((u) => u.endsWith(`:${port}`) || u.includes(`:${port}/`))) await this.stop(run.info.projectId)
    for (const pid of pids) await killTree(pid, true)
    return { pids, message: `Stopped ${pids.map((p) => `pid ${p}`).join(', ')} on port ${port}.` }
  }

  /** Every running .NET process with its listening ports, matched to the known projects and runs. */
  async runningApps(): Promise<DotnetApp[]> {
    const known = [...this.projects.values()]
    const roots = [...new Set(known.map((p) => path.resolve(p.root)))]
    const [raw, ports] = await Promise.all([listRunningDotnet(roots), listeningPorts()])
    const runs = [...this.runs.values()].filter((r) => r.child && r.info.pid).map((r) => ({ pid: r.info.pid!, projectId: r.info.projectId }))
    return annotateApps(
      raw.filter((p) => p.pid !== process.pid),
      ports,
      known.map((k) => ({ id: k.project.id, name: k.project.name, root: k.root })),
      runs,
      isWindows
    )
  }

  /**
   * Stops every running instance of the projects (default: the focused workspace's): the runs we
   * started, then any other copy found by its executable or command line, with the `dotnet run` /
   * `dotnet watch` above it so it does not come back.
   */
  async stopInstances(projectIds?: string[]): Promise<{ stopped: number; message: string }> {
    if (!projectIds) {
      await this.refresh()
      projectIds = this.discovery?.projects.map((p) => p.id) ?? []
    }
    const wanted = new Set(projectIds.map(normalizeId))
    if (!wanted.size) return { stopped: 0, message: 'No .NET projects in this workspace.' }
    const names = projectIds.map((id) => this.projects.get(id)?.project.name).filter((n): n is string => !!n)
    const label = names.length === 1 ? names[0] : 'this workspace\'s projects'
    const ours = [...this.runs.values()].filter((r) => (r.child || r.following) && wanted.has(normalizeId(r.info.projectId)))
    await Promise.all(ours.map((r) => this.stop(r.info.projectId)))
    // What is left was started elsewhere (or survived its run). Never our build or tools.
    const exclude = new Set<number>([process.pid])
    if (this.activeBuild?.child.pid) exclude.add(this.activeBuild.child.pid)
    for (const child of this.tools) if (child.pid) exclude.add(child.pid)
    const pids = instanceRoots(await this.runningApps(), wanted, isWindows, exclude)
    const killed = (await Promise.all(pids.map((pid) => killTree(pid, true)))).filter(Boolean).length
    const stopped = ours.length + killed
    const message = !stopped
      ? `No running instances of ${label}.`
      : `Stopped ${stopped} instance${stopped === 1 ? '' : 's'} of ${label}` +
        (killed && ours.length ? ` (${ours.length} started here, ${killed} started elsewhere).` : killed ? ' started outside Orca Dot Net.' : '.')
    return { stopped, message }
  }

  statusSummary(): string {
    const runs = [...this.runs.values()].map((r) => r.info)
    if (!runs.length && !this.activeBuild) return 'Orca Dot Net: no .NET projects are running.'
    const lines = runs.map((r) => `${r.projectName}: ${r.status}${r.pid ? ` (pid ${r.pid})` : ''}${r.urls.length ? ` ${r.urls.join(' ')}` : ''}`)
    if (this.activeBuild) lines.unshift(`Building ${this.activeBuild.record.targetName}…`)
    return lines.join('\n')
  }

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.flushTimer) clearTimeout(this.flushTimer)
    const pids = [...this.runs.values()].filter((r) => r.child && r.info.pid).map((r) => r.info.pid!)
    if (this.activeBuild?.child.pid) pids.push(this.activeBuild.child.pid)
    for (const child of this.tools) if (child.pid) pids.push(child.pid)
    for (const run of this.runs.values()) run.stopRequested = true
    this.agent.dispose()
    this.maui.dispose()
    await this.diag.dispose()
    await this.publish.dispose()
    await Promise.all(pids.map((pid) => killTree(pid, true)))
  }
}

let current: Controller | null = null

/**
 * What Orca accepts as an answer: plain JSON. Orca validates the object itself, so a field set to
 * undefined, NaN or Infinity fails the whole request ("answered with a non-JSON value"); a round
 * trip drops undefined fields and turns non-finite numbers into null.
 */
export function plainJson<T>(value: T): T {
  return value === undefined ? (null as T) : (JSON.parse(JSON.stringify(value)) as T)
}

export default function activate(host: OrcaWorkerApi): void {
  // Posts to panels go through plainJson too; everything else is Orca's own object.
  const post = host.panels.post.bind(host.panels) as (event: string, payload?: unknown, options?: { panel?: string }) => void
  const orca: OrcaWorkerApi = Object.create(host, {
    panels: { value: { handle: host.panels.handle.bind(host.panels), post: (event: string, payload?: unknown, options?: { panel?: string }) => post(event, plainJson(payload ?? null), options) } }
  })
  const c = new Controller(orca)
  current = c
  const ready = Promise.all([c.load(), c.publish.load()])
  const panels = orca.panels
  // Every answer goes through plainJson, so no handler can send Orca a non-JSON value.
  const h = {
    handle: ((name: string, handler: (input: unknown, context: unknown) => unknown) =>
      panels.handle(name as never, (async (input: unknown, context: unknown) => plainJson(await handler(input, context))) as never)) as typeof panels.handle
  }

  h.handle('ctx.refresh', async ({ force }) => {
    await ready
    return c.refresh(force)
  })
  h.handle('run.start', async ({ projectId, profile, watch }) => c.start(projectId, profile, watch))
  h.handle('run.stop', async ({ projectId }) => ({ ok: await c.stop(projectId) }))
  h.handle('run.restart', async ({ projectId }) => c.restart(projectId))
  h.handle('run.terminal', async ({ projectId, profile, watch }) => c.runInTerminal(projectId, profile, watch))
  h.handle('run.stopAll', async ({ rootOnly }) => {
    const root = rootOnly ? (await c.refresh()).discovery?.root : undefined
    return { stopped: await c.stopAll(root) }
  })
  h.handle('run.clearEnded', async () => ({ removed: c.clearEnded() }))
  h.handle('startup.start', async () => {
    await ready
    const snapshot = await c.refresh()
    return { started: await c.startMany(snapshot.prefs.startup) }
  })
  h.handle('group.save', async ({ name, projects }) => c.saveGroup(name, projects))
  h.handle('group.delete', async ({ name }) => c.deleteGroup(name))
  h.handle('group.start', async ({ name }) => ({ started: await c.startMany(c.group(name)) }))
  h.handle('group.stop', async ({ name }) => ({ stopped: await c.stopMany(c.group(name)) }))
  h.handle('prefs.set', async (patch) => c.setPrefs(patch))
  h.handle('prefs.toggle', async ({ list, relPath }) => c.toggle(list, relPath))
  h.handle('build.run', async ({ target, action }) => c.build(target, action))
  h.handle('build.cancel', async () => ({ ok: await c.cancelBuild() }))
  h.handle('logs.get', async ({ source, limit }) => ({ lines: c.logTail(source, limit) }))
  h.handle('logs.clear', async ({ source }) => {
    c.clearLogs(source)
    return { ok: true }
  })
  h.handle('logs.entry', async ({ source, seq }) => ({ text: c.entryText(source, seq) }))
  h.handle('logs.pin', async ({ source, seq }) => ({ pins: await c.pin(source, seq) }))
  h.handle('logs.unpin', async ({ source, seq }) => ({ pins: await c.unpin(source, seq) }))
  h.handle('logs.sendToAgent', async ({ source, seq }) => c.sendEntryToAgent(source, seq))
  h.handle('diag.sendToAgent', async () => c.sendDiagnosticsToAgent())
  h.handle('file.open', async ({ file }) => ({ opened: await c.openFile(file) }))
  h.handle('files.list', async ({ dir }) => c.listFiles(dir))
  h.handle('files.reveal', async ({ path: p }) => {
    const found = await pathKind(p)
    if (!found) fail('invalid_params', `${path.resolve(p)} no longer exists.`)
    return { opened: revealPath(found.full, found.isDir) }
  })
  h.handle('proc.list', async () => ({ processes: await c.orphanProcesses() }))
  h.handle('proc.kill', async ({ pid }) => c.killPid(pid))
  h.handle('port.free', async ({ port }) => c.freePort(port))
  h.handle('apps.list', async () => {
    await ready
    return { apps: await c.runningApps() }
  })
  h.handle('apps.stopInstances', async ({ projectIds }) => {
    await ready
    return c.stopInstances(projectIds)
  })

  // 5. URLs and endpoints
  h.handle('endpoints.probe', async ({ projectId }) => ({ links: await c.endpoints.probe(projectId) }))
  h.handle('http.files', async () => {
    await ready
    return { files: await c.endpoints.files() }
  })
  h.handle('http.send', async ({ file, index, env }) => c.endpoints.send(file, index, env))

  // 6. Testing
  h.handle('tests.get', async () => {
    await ready
    await c.refresh()
    return c.tests.get()
  })
  h.handle('tests.discover', async ({ projectIds }) => c.tests.discover(projectIds))
  h.handle('tests.run', async (input) => c.tests.run(input))
  h.handle('tests.cancel', async () => ({ ok: await c.tests.cancel() }))
  h.handle('tests.sendToAgent', async ({ keys }) => c.tests.sendToAgent(keys))

  // 7. NuGet
  h.handle('nuget.get', async () => {
    await ready
    await c.refresh()
    return c.nuget.get()
  })
  h.handle('nuget.refresh', async (options) => c.nuget.refresh(options))
  h.handle('nuget.search', async ({ query, prerelease, source }) => c.nuget.search(query, prerelease, source))
  h.handle('nuget.versions', async ({ id, prerelease }) => c.nuget.versions(id, prerelease))
  h.handle('nuget.sources', async () => c.nuget.sources())
  h.handle('nuget.saveSource', async (input) => c.nuget.saveSource(input))
  h.handle('nuget.removeSource', async ({ name }) => c.nuget.removeSource(name))
  h.handle('nuget.enableSource', async ({ name, enabled }) => c.nuget.enableSource(name, enabled))
  h.handle('nuget.install', async ({ projectIds, id, version }) => c.nuget.install(projectIds, id, version))
  h.handle('nuget.remove', async ({ projectIds, id }) => c.nuget.remove(projectIds, id))

  // 8. EF Core
  h.handle('ef.get', async () => {
    await ready
    await c.refresh()
    return c.ef.get()
  })
  h.handle('ef.checkTool', async () => c.ef.checkTool())
  h.handle('ef.installTool', async ({ update }) => c.ef.installTool(update))
  h.handle('ef.refresh', async () => c.ef.refresh())
  h.handle('ef.add', async ({ name, outputDir }) => c.ef.add(name, outputDir))
  h.handle('ef.update', async ({ target }) => c.ef.update(target))
  h.handle('ef.remove', async ({ force }) => c.ef.remove(force))
  h.handle('ef.script', async (options) => ({ sql: await c.ef.script(options) }))

  // 9. Environment and configuration
  h.handle('env.info', async ({ force }) => {
    await ready
    await c.refresh()
    return c.config.info(force)
  })
  h.handle('env.pinSdk', async ({ version, rollForward }) => c.config.pinSdk(version, rollForward))
  h.handle('env.trustCert', async () => c.config.trustCert())
  h.handle('launch.setEnv', async ({ projectId, profile, variables }) => ({
    project: await c.config.setLaunchEnv(projectId, profile, variables)
  }))
  h.handle('secrets.get', async ({ projectId }) => c.config.secrets(projectId))
  h.handle('secrets.init', async ({ projectId }) => c.config.initSecrets(projectId))
  h.handle('secrets.set', async ({ projectId, key, value }) => c.config.setSecret(projectId, key, value))
  h.handle('secrets.remove', async ({ projectId, key }) => c.config.removeSecret(projectId, key))

  // 10. Scaffolding
  h.handle('scaffold.templates', async ({ force }) => {
    await ready
    await c.refresh()
    return c.scaffold.templates(force)
  })
  h.handle('scaffold.template', async ({ shortName, language }) => c.scaffold.template(shortName, language))
  h.handle('scaffold.create', async (input) => c.scaffold.create(input))
  h.handle('scaffold.solutionAdd', async ({ solutionId, projectId, folder }) => ({ ok: await c.scaffold.solutionAdd(solutionId, projectId, folder) }))
  h.handle('scaffold.solutionRemove', async ({ solutionId, projectId }) => ({ ok: await c.scaffold.solutionRemove(solutionId, projectId) }))
  h.handle('scaffold.referenceAdd', async ({ projectId, referenceIds }) => ({ project: await c.scaffold.referenceAdd(projectId, referenceIds) }))
  h.handle('scaffold.referenceRemove', async ({ projectId, referenceId }) => ({ project: await c.scaffold.referenceRemove(projectId, referenceId) }))

  // 11. Containers and Aspire
  h.handle('containers.get', async ({ force }) => {
    await ready
    await c.refresh()
    return c.containers.get(force)
  })
  h.handle('docker.build', async ({ dockerfile, tag, context }) => c.containers.build(dockerfile, tag, context))
  h.handle('docker.publish', async ({ projectId, tag }) => c.containers.publish(projectId, tag))
  h.handle('docker.compose', async ({ file, action }) => c.containers.compose(file, action))
  h.handle('docker.container', async ({ id, action }) => c.containers.container(id, action))
  h.handle('docker.logs', async ({ id, name, tail }) => ({ source: await c.containers.logs(id, name, tail) }))

  // 12. Diagnostics
  h.handle('diag.get', async () => {
    await ready
    await c.refresh()
    return c.diag.get()
  })
  h.handle('diag.checkTools', async () => c.diag.checkTools())
  h.handle('diag.installTool', async ({ tool }) => c.diag.installTool(tool))
  h.handle('diag.targets', async () => ({ targets: await c.diag.targets() }))
  h.handle('diag.countersStart', async ({ pid }) => c.diag.countersStart(pid))
  h.handle('diag.countersStop', async () => c.diag.countersStop())
  h.handle('diag.trace', async ({ pid, seconds, profile, format }) => c.diag.trace(pid, seconds, profile, format))
  h.handle('diag.dump', async ({ pid, type }) => c.diag.dump(pid, type))
  h.handle('diag.gcdump', async ({ pid }) => c.diag.gcdump(pid))
  h.handle('diag.read', async ({ file }) => c.diag.read(file))
  h.handle('diag.delete', async ({ file }) => c.diag.remove(file))

  // 14. Publish
  h.handle('publish.get', async ({ force }) => {
    await ready
    await c.refresh()
    return c.publish.get(force)
  })
  h.handle('publish.save', async (input) => c.publish.save(input))
  h.handle('publish.rename', async ({ file, name }) => c.publish.rename(file, name))
  h.handle('publish.duplicate', async ({ file }) => c.publish.duplicate(file))
  h.handle('publish.delete', async ({ file }) => c.publish.remove(file))
  h.handle('publish.setPassword', async ({ file, password }) => c.publish.setPassword(file, password))
  h.handle('publish.run', async ({ file, password }) => {
    await ready
    return c.publish.run(file, password)
  })
  h.handle('publish.cancel', async () => ({ ok: await c.publish.cancel() }))
  h.handle('publish.tools', async () => c.publish.checkTools())
  h.handle('publish.azure', async ({ kind }) => c.publish.azure(kind))
  h.handle('publish.import', async ({ projectId, content, path: file }) => c.publish.importSettings(projectId, content, file))
  h.handle('publish.openFolder', async ({ path: dir }) => ({ opened: await c.publish.openFolder(dir) }))
  h.handle('publish.openTarget', async ({ file }) => c.publish.openTarget(file))
  h.handle('publish.workflow', async ({ file }) => ({ file: await c.publish.workflow(file) }))

  // 15. MAUI, devices and wireless ADB
  h.handle('maui.get', async ({ force }) => {
    await ready
    return c.maui.get(force)
  })
  h.handle('maui.devices', async () => c.maui.devices())
  h.handle('maui.emulator', async ({ avd, cold }) => c.maui.startEmulator(avd, cold))
  h.handle('adb.pair', async ({ endpoint, code }) => c.maui.pair(endpoint, code))
  h.handle('adb.connect', async ({ endpoint }) => c.maui.connect(endpoint))
  h.handle('adb.disconnect', async ({ serial }) => c.maui.disconnect(serial))
  h.handle('adb.tcpip', async ({ serial, port }) => c.maui.tcpip(serial, port))
  h.handle('adb.qrStart', async () => c.maui.qrStart())
  h.handle('adb.qrCancel', async () => c.maui.qrCancel())
  h.handle('adb.restart', async () => c.maui.restartServer())
  h.handle('adb.shell', async ({ serial }) => {
    await c.refresh()
    return c.maui.shell(serial)
  })
  h.handle('adb.logcat', async ({ serial, stop }) => c.maui.logcat(serial, stop))
  h.handle('adb.screenshot', async ({ serial }) => c.maui.screenshot(serial))

  // 13. Orca integration
  h.handle('worktrees.get', async () => {
    await ready
    const snap = await c.refresh()
    c.worktrees.invalidate()
    return c.worktrees.state(snap.discovery?.root ?? null)
  })
  h.handle('worktrees.start', async ({ workspaceId, relPath }) => {
    const ws = await c.worktrees.workspace(workspaceId)
    if (!ws) fail('invalid_params', 'Unknown worktree. Refresh the Worktrees window.')
    if (ws.hostId && ws.hostId !== 'local') fail('unavailable', `${ws.name} runs on ${ws.hostId}. Orca Dot Net runs dotnet on this machine only.`)
    const d = await c.discoverRoot(ws.path)
    const project = d.projects.find((p) => p.relPath === relPath)
    if (!project) fail('invalid_params', `${ws.name} has no project ${relPath}.`)
    return c.start(project.id)
  })
  h.handle('worktrees.stop', async ({ workspaceId, relPath }) => {
    const ws = await c.worktrees.workspace(workspaceId)
    const project = ws && c.discoveryOf(ws.path)?.projects.find((p) => p.relPath === relPath)
    return { ok: project ? await c.stop(project.id) : false }
  })
  h.handle('agent.report', async () => {
    await ready
    const snap = await c.refresh()
    if (!snap.discovery) fail('unavailable', snap.problem ?? 'Open a workspace first.')
    return c.agent.report(snap.discovery.root)
  })
  h.handle('agent.run', async ({ action, project, filter }) => {
    await ready
    const snap = await c.refresh()
    if (!snap.discovery) fail('unavailable', snap.problem ?? 'Open a workspace first.')
    return c.agent.run(snap.discovery.root, action, project ?? null, filter ?? null)
  })
  h.handle('agent.bridge', async ({ enable }) => {
    await ready
    const snap = await c.refresh()
    if (!snap.discovery) fail('unavailable', snap.problem ?? 'Open a workspace first.')
    if (typeof enable === 'boolean') return c.agent.setBridge(snap.discovery.root, enable)
    return c.agent.bridgeState(snap.discovery.root)
  })
  h.handle('agent.sendReport', async () => {
    await ready
    const snap = await c.refresh()
    if (!snap.discovery) fail('unavailable', snap.problem ?? 'Open a workspace first.')
    const body = await c.agent.failureSummary(snap.discovery.root)
    if (!body) return { sent: false, agent: null, reason: 'Nothing is failing: the last build, tests and runs are fine.' }
    return c.sendToAgent(body, snap.discovery.workspaceId)
  })

  orca.hooks.on('agent.tool.after', (event) => {
    try {
      c.agent.toolAfter(event)
    } catch (error) {
      c.log(`agent.tool.after: ${(error as Error).message}`)
    }
  })
  void ready.then(() => c.agent.start())

  orca.commands.register('dotnet.status', async () => {
    await ready
    return c.statusSummary()
  })
  orca.commands.register('dotnet.stopAll', async () => {
    const stopped = await c.stopAll()
    return stopped ? `Stopped ${stopped} .NET project${stopped === 1 ? '' : 's'}.` : 'Nothing was running.'
  })
  orca.commands.register('dotnet.test', async (_args, { signal }) => {
    await ready
    const snapshot = await c.refresh()
    if (!snapshot.discovery?.projects.some((p) => p.kind === 'test')) return snapshot.problem ?? 'There are no test projects in this workspace.'
    const record = await c.tests.run({})
    // Wait for the run so the command answers with its result.
    while (c.tests.get().run?.id === record.id && !signal.aborted) await new Promise((r) => setTimeout(r, 500))
    const done = c.tests.get().history.find((h) => h.id === record.id)
    if (!done) return 'Tests are still running. Open the Orca Dot Net panel to follow them.'
    if (done.status === 'error') return `The test run failed: ${done.error ?? 'see the Tests output in the Orca Dot Net panel'}`
    const failed = c.tests.get().tests.filter((t) => t.outcome === 'failed').map((t) => `  ✗ ${t.fullName}`)
    return [`${done.passed} passed, ${done.failed} failed, ${done.skipped} skipped.`, ...failed.slice(0, 20)].join('\n')
  })
  // Publishes again with the profile used last in this workspace (Visual Studio's "Publish Selection").
  orca.commands.register('dotnet.publish', async (_args, { signal }) => {
    await ready
    const snapshot = await c.refresh()
    if (!snapshot.discovery?.projects.length) return snapshot.problem ?? 'No .NET projects in this workspace.'
    const { profiles, history } = await c.publish.get(true)
    const last = history.find((r) => profiles.some((p) => p.file.toLowerCase() === r.file.toLowerCase()))
    const file = last?.file ?? (profiles.length === 1 ? profiles[0].file : null)
    if (!file) return profiles.length ? 'Pick a profile in the Publish window of the Orca Dot Net panel first.' : 'No publish profiles yet. Create one in the Publish window of the Orca Dot Net panel.'
    let record
    try {
      record = await c.publish.run(file)
    } catch (error) {
      return (error as Error).message
    }
    const done = await c.publish.wait(record.id, signal)
    if (!done) return `Publishing ${record.projectName} (${record.profileName}). Open the Orca Dot Net panel to follow it.`
    if (done.status === 'succeeded') return `Published ${done.projectName} with ${done.profileName}${done.location ? ` to ${done.location}` : ''}.`
    return done.status === 'cancelled' ? 'The publish was cancelled.' : `Publishing ${done.projectName} failed: ${done.error ?? 'see the Publish output'}`
  })
  orca.commands.register('dotnet.build', async () => {
    await ready
    const snapshot = await c.refresh()
    const target = snapshot.discovery?.solutions[0]?.id ?? snapshot.discovery?.projects[0]?.id
    if (!target) return snapshot.problem ?? 'No solution or project to build.'
    const record = await c.build(target, 'build')
    return `Building ${record.targetName}. Open the Orca Dot Net panel for errors.`
  })
  // Answers with the structured report an agent hook needs: build errors and test failures.
  orca.commands.register('dotnet.buildTest', async (args) => {
    await ready
    const snapshot = await c.refresh()
    if (!snapshot.discovery?.projects.length) return snapshot.problem ?? 'No .NET projects in this workspace.'
    const a = (args && typeof args === 'object' ? args : {}) as { project?: unknown; filter?: unknown; action?: unknown }
    const action = typeof a.action === 'string' ? (a.action as 'build' | 'test' | 'build-test') : 'build-test'
    return plainJson(await c.agent.run(snapshot.discovery.root, action, typeof a.project === 'string' ? a.project : null, typeof a.filter === 'string' ? a.filter : null))
  })
}

export async function deactivate(): Promise<void> {
  await current?.dispose()
  current = null
}
