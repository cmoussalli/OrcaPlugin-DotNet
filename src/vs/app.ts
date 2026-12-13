// Orca Dot Net's Visual Studio-style panel: standard toolbar, Solution Explorer, and the Error List,
// Output and Processes tool windows plus the feature windows in tools/, over src/worker.ts.
import { findLocation } from '../lib/logs'
import {
  BUILD_SOURCE,
  DIAG_SOURCE,
  DOCKER_SOURCE,
  EF_SOURCE,
  LIVE_STATUSES,
  MAUI_SOURCE,
  type MauiState,
  NUGET_SOURCE,
  PUBLISH_SOURCE,
  SCAFFOLD_SOURCE,
  TEST_SOURCE,
  type ContainersState,
  type DiagState,
  type EfState,
  type NugetState,
  type PublishState,
  type TestState,
  type BuildAction,
  type BuildRecord,
  type Diagnostic,
  type Discovery,
  type FileEntry,
  type DotnetState,
  type LogLine,
  type OsProcess,
  type PinnedEntry,
  type Prefs,
  type ProjectInfo,
  type RunInfo,
  type Snapshot,
  type SolutionInfo
} from '../protocol'
import { ctx, type MenuItem, type ToolModule } from './ctx'
import { h, type Child } from './dom'
import { ACTION_LABEL, KIND_LABEL, LEVEL_TAG, STATUS_LABEL, baseName, clock, duration, passesLevel } from './format'
import { icon, projectIcon } from './icons'
import { CSS } from './style'
import { containersTool, setContainersState } from './tools/containers'
import { diagnose, diagTool, setDiagState } from './tools/diagnostics'
import { efTool, setEfState } from './tools/ef'
import {
  currentFramework,
  devicesFor,
  deviceOptions,
  deviceValue,
  ensureMaui,
  frameworkOptions,
  mauiTool,
  onMauiState,
  PLATFORM_ICON,
  setDevice,
  setFramework,
  setMauiState
} from './tools/maui'
import { endpointsTool } from './tools/endpoints'
import { envTool } from './tools/env'
import { nugetTool, setNugetState } from './tools/nuget'
import { publishProject, publishTool, setPublishState } from './tools/publish'
import { newItemIn, newProjectIn, referencesOf, scaffoldTool } from './tools/scaffold'
import { setTestState, testsTool } from './tools/tests'
import { worktreesTool } from './tools/worktrees'
import { appsTool, reloadApps, stopProjectInstances } from './tools/apps'
import { ic, sep, tb } from './ui'

/** Tool windows beyond the MVP's Error List, Output and Processes, in tab order. */
const MODULES: ToolModule[] = [appsTool, endpointsTool, testsTool, nugetTool, efTool, envTool, scaffoldTool, containersTool, publishTool, diagTool, mauiTool, worktreesTool]
const moduleOf = (id: string) => MODULES.find((m) => m.id === id)

// ------------------------------------------------------------------ bridge to Orca and the worker

type Bridge = {
  request(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>
  on(event: string, handler: (payload: never) => void): { dispose(): void }
}
const frame = () => globalThis.orca
const bridge = (): Bridge => frame().plugin as unknown as Bridge

async function call<T>(name: string, input: unknown = {}, timeoutMs = 30000): Promise<T | undefined> {
  try {
    return (await bridge().request(name, input, { timeoutMs })) as T
  } catch (error) {
    showBanner(error instanceof Error ? error.message : String(error))
    return undefined
  }
}

async function tryCall<T>(name: string, input: unknown = {}, timeoutMs = 30000): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    return { ok: true, value: (await bridge().request(name, input, { timeoutMs })) as T }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

// ------------------------------------------------------------------ state

/** 'errors' | 'output' | 'processes', or a tool module's id. */
type Tool = string
type Level = 'all' | 'info' | 'warn' | 'error'

const S = {
  snap: null as Snapshot | null,
  loading: false,
  logs: {} as Record<string, LogLine[]>,
  selected: null as string | null,
  toggled: new Set<string>(),
  tool: 'output' as Tool,
  showErrors: true,
  showWarnings: true,
  errSearch: '',
  errSort: { col: 'sev', dir: 1 },
  errSel: null as number | null,
  outSource: '',
  outLevel: 'all' as Level,
  outSearch: '',
  wrap: false,
  follow: true,
  selLine: null as number | null,
  exSearch: '',
  favOnly: false,
  target: '',
  runSel: null as string | null,
  orphans: null as OsProcess[] | null,
  orphanSel: new Set<number>(),
  scanning: false,
  port: '',
  menu: null as { x: number; y: number; items: MenuItem[] } | null,
  banner: null as { text: string; tone: 'error' | 'warning' } | null,
  message: null as { text: string; icon: string; until: number } | null,
  split: 0.5,
  groupDraft: null as string | null
}

const UI_KEY = 'orcanet.vs.ui.v1'
const PERSISTED = ['tool', 'showErrors', 'showWarnings', 'outLevel', 'wrap', 'favOnly', 'target', 'split', 'outSource'] as const

function loadUi(): void {
  try {
    const raw = JSON.parse(localStorage.getItem(UI_KEY) ?? '{}') as Record<string, unknown>
    for (const key of PERSISTED) if (key in raw) (S as Record<string, unknown>)[key] = raw[key]
    if (Array.isArray(raw.toggled)) S.toggled = new Set(raw.toggled as string[])
  } catch {
    // No storage in this frame: defaults it is.
  }
}

function saveUi(): void {
  try {
    const out: Record<string, unknown> = { toggled: [...S.toggled] }
    for (const key of PERSISTED) out[key] = (S as Record<string, unknown>)[key]
    localStorage.setItem(UI_KEY, JSON.stringify(out))
  } catch {
    // Ignore.
  }
}

// ------------------------------------------------------------------ derived

const discovery = (): Discovery | null => S.snap?.discovery ?? null
const prefs = (): Prefs | null => S.snap?.prefs ?? null
const projects = (): ProjectInfo[] => discovery()?.projects ?? []
const projectById = (id: string) => projects().find((p) => p.id === id)
const runOf = (id: string): RunInfo | undefined => S.snap?.runs.find((r) => r.projectId === id)
const isLive = (run: RunInfo | undefined): boolean => !!run && LIVE_STATUSES.includes(run.status)
const sameRoot = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const liveHere = (): RunInfo[] => {
  const root = discovery()?.root
  return (S.snap?.runs ?? []).filter((r) => isLive(r) && (!root || sameRoot(r.root, root)))
}
const activeBuild = (): BuildRecord | undefined => S.snap?.builds.find((b) => b.status === 'running')
const isStartup = (p: ProjectInfo) => !!prefs()?.startup.includes(p.relPath)
const isFavorite = (p: ProjectInfo) => !!prefs()?.favorites.includes(p.relPath)
const profileOf = (p: ProjectInfo): string | null => {
  const runnable = p.launchProfiles.filter((x) => x.runnable)
  const saved = prefs()?.profileByProject[p.relPath]
  return runnable.find((x) => x.name === saved)?.name ?? runnable[0]?.name ?? null
}
const watchOf = (p: ProjectInfo) => !!prefs()?.watchByProject[p.relPath]
const errorsCount = () => (S.snap?.diagnostics ?? []).filter((d) => d.severity === 'error').length
const warningsCount = () => (S.snap?.diagnostics ?? []).filter((d) => d.severity === 'warning').length

type Target =
  | { kind: 'project'; key: string; label: string; projects: ProjectInfo[] }
  | { kind: 'startup'; key: string; label: string; projects: ProjectInfo[] }
  | { kind: 'group'; key: string; label: string; projects: ProjectInfo[]; name: string }

function byRel(rels: string[]): ProjectInfo[] {
  return rels.map((r) => projects().find((p) => p.relPath === r)).filter((p): p is ProjectInfo => !!p && p.runnable)
}

function target(): Target | null {
  const p = prefs()
  if (!p) return null
  const pick = (key: string): Target | null => {
    if (key === 'startup') {
      const list = byRel(p.startup)
      return list.length ? { kind: 'startup', key, label: list.length === 1 ? list[0].name : `Startup Projects (${list.length})`, projects: list } : null
    }
    if (key.startsWith('group:')) {
      const name = key.slice(6)
      const group = p.groups.find((g) => g.name === name)
      const list = group ? byRel(group.projects) : []
      return list.length ? { kind: 'group', key, label: name, projects: list, name } : null
    }
    const project = projectById(key)
    return project?.runnable ? { kind: 'project', key, label: project.name, projects: [project] } : null
  }
  return (
    (S.target && pick(S.target)) ||
    pick('startup') ||
    (projects().find((x) => x.runnable) ? pick(projects().find((x) => x.runnable)!.id) : null)
  )
}

function mainSolution(): SolutionInfo | undefined {
  const d = discovery()
  if (!d) return undefined
  if (S.selected?.startsWith('sln:')) return d.solutions.find((s) => s.id === S.selected!.slice(4))
  return d.solutions[0]
}

function buildTargetFor(): { id: string; name: string } | null {
  const sln = mainSolution()
  if (sln) return { id: sln.id, name: sln.name }
  const p = S.selected?.startsWith('prj:') ? projectById(S.selected.slice(4)) : projects()[0]
  return p ? { id: p.id, name: p.name } : null
}

// ------------------------------------------------------------------ actions

let refreshing: Promise<void> | null = null

function refresh(force = false): Promise<void> {
  if (refreshing && !force) return refreshing
  // A rescan reads the folders again too.
  if (force) dirCache.clear()
  S.loading = true
  invalidate('explorer', 'status')
  refreshing = (async () => {
    const snap = await call<Snapshot>('ctx.refresh', { force }, 60000)
    if (snap) {
      const before = S.snap?.discovery?.root ?? null
      S.snap = snap
      const after = snap.discovery?.root ?? null
      if (!S.outSource || (S.outSource !== BUILD_SOURCE && !(S.outSource in TOOL_SOURCES) && !projectById(S.outSource) && !runOf(S.outSource)))
        S.outSource = snap.runs[0]?.projectId ?? BUILD_SOURCE
      void loadLogs(S.outSource)
      // Another workspace: the tool windows drop what they knew and reload if open.
      if ((before ?? '').toLowerCase() !== (after ?? '').toLowerCase()) {
        for (const m of MODULES) m.onRoot?.(after)
        moduleOf(S.tool)?.onShow?.()
      }
    }
    S.loading = false
    refreshing = null
    invalidate()
  })()
  return refreshing
}

async function loadLogs(source: string): Promise<void> {
  if (!source) return
  const answer = await call<{ lines: LogLine[] }>('logs.get', { source, limit: 3000 })
  if (answer) {
    S.logs[source] = answer.lines
    invalidate('tool')
  }
}

function flash(text: string, iconName = 'info', ms = 6000): void {
  S.message = { text, icon: iconName, until: Date.now() + ms }
  invalidate('status')
  setTimeout(() => invalidate('status'), ms + 50)
}

function showBanner(text: string, tone: 'error' | 'warning' = 'error'): void {
  S.banner = { text, tone }
  invalidate('banner')
}

function showOutput(source: string): void {
  S.outSource = source
  S.tool = 'output'
  S.selLine = null
  S.follow = true
  saveUi()
  void loadLogs(source)
  invalidate('tool')
}

async function start(p: ProjectInfo, watch?: boolean): Promise<void> {
  showOutput(p.id)
  const run = await call<RunInfo>('run.start', { projectId: p.id, ...(watch === undefined ? {} : { watch }) })
  if (run) flash(`Starting ${p.name}${run.watch ? ' with Hot Reload' : ''}…`, 'play')
}

async function stop(id: string): Promise<void> {
  const name = projectById(id)?.name ?? runOf(id)?.projectName ?? 'project'
  flash(`Stopping ${name}…`, 'stop')
  await call('run.stop', { projectId: id })
}

async function restart(id: string): Promise<void> {
  showOutput(id)
  await call('run.restart', { projectId: id }, 45000)
}

async function startTarget(): Promise<void> {
  const t = target()
  if (!t) return flash('No startup project. Right-click a project and choose Set as Startup Project.', 'warning')
  if (t.kind === 'project') return start(t.projects[0])
  showOutput(t.projects[0].id)
  flash(`Starting ${t.label}…`, 'play')
  if (t.kind === 'startup') await call('startup.start', {}, 120000)
  else await call('group.start', { name: t.name }, 120000)
}

async function stopAll(): Promise<void> {
  const live = liveHere()
  if (!live.length) return
  flash(`Stopping ${live.length} project${live.length === 1 ? '' : 's'}…`, 'stop')
  await Promise.all(live.map((r) => call('run.stop', { projectId: r.projectId })))
}

/** Stops every running instance of the workspace's apps (or of some projects), wherever it was started. */
async function stopInstances(only?: ProjectInfo[]): Promise<void> {
  flash(only?.length === 1 ? `Stopping every instance of ${only[0].name}…` : "Stopping every running instance of this workspace's apps…", 'stop')
  await stopProjectInstances(only?.map((p) => p.id))
  reloadApps()
}

async function restartAll(): Promise<void> {
  const live = liveHere()
  for (const r of live) await call('run.restart', { projectId: r.projectId }, 45000)
}

async function build(action: BuildAction, id?: string, name?: string): Promise<void> {
  const t = id ? { id, name: name ?? baseName(id) } : buildTargetFor()
  if (!t) return
  S.logs[BUILD_SOURCE] = []
  const record = await call<BuildRecord>('build.run', { target: t.id, action })
  if (record) {
    S.tool = action.startsWith('format') ? 'output' : S.tool === 'processes' ? 'output' : S.tool
    S.outSource = BUILD_SOURCE
    S.follow = true
    invalidate()
  }
}

async function setPrefs(patch: Partial<Prefs>): Promise<void> {
  const next = await call<Prefs>('prefs.set', patch)
  if (next && S.snap) {
    S.snap = { ...S.snap, prefs: next }
    invalidate()
  }
}

async function togglePref(list: 'favorites' | 'startup', p: ProjectInfo): Promise<void> {
  const next = await call<Prefs>('prefs.toggle', { list, relPath: p.relPath })
  if (next && S.snap) {
    S.snap = { ...S.snap, prefs: next }
    invalidate()
  }
}

async function setStartup(p: ProjectInfo): Promise<void> {
  await setPrefs({ startup: [p.relPath] })
  S.target = p.id
  saveUi()
  flash(`${p.name} is the startup project.`, 'rocket')
}

async function toggleWatch(): Promise<void> {
  const t = target()
  if (!t) return
  const on = !t.projects.every(watchOf)
  await setPrefs({ watchByProject: Object.fromEntries(t.projects.map((p) => [p.relPath, on])) })
  flash(on ? `Hot Reload on for ${t.label}: runs use dotnet watch.` : `Hot Reload off for ${t.label}.`, 'flame')
}

async function sendDiagnostics(): Promise<void> {
  const r = await call<{ sent: boolean; agent: string | null; reason?: string }>('diag.sendToAgent', {})
  if (r) r.sent ? flash(`Errors sent to ${r.agent}. Review them in its terminal.`, 'agent') : showBanner(r.reason ?? 'No agent found.', 'warning')
}

async function sendEntry(source: string, seq: number): Promise<void> {
  const r = await call<{ sent: boolean; agent: string | null; reason?: string }>('logs.sendToAgent', { source, seq })
  if (r) r.sent ? flash(`Sent to ${r.agent}. Review it in its terminal.`, 'agent') : showBanner(r.reason ?? 'No agent found.', 'warning')
}

async function pin(source: string, seq: number): Promise<void> {
  const r = await call<{ pins: PinnedEntry[] }>('logs.pin', { source, seq })
  if (r && S.snap) {
    S.snap = { ...S.snap, pins: r.pins }
    flash('Pinned.', 'pin')
    invalidate('tool')
  }
}

async function unpin(source: string, seq: number): Promise<void> {
  const r = await call<{ pins: PinnedEntry[] }>('logs.unpin', { source, seq })
  if (r && S.snap) {
    S.snap = { ...S.snap, pins: r.pins }
    invalidate('tool')
  }
}

async function openFile(file: string): Promise<void> {
  const r = await call<{ opened: boolean }>('file.open', { file })
  if (r?.opened) flash(`Opened ${baseName(file)}.`, 'go-to', 3000)
}

async function entryLocation(source: string, seq: number): Promise<{ file: string; line: number } | null> {
  const r = await call<{ text: string }>('logs.entry', { source, seq })
  return r ? findLocation(r.text) : null
}

async function scan(): Promise<void> {
  S.scanning = true
  invalidate('tool')
  const r = await call<{ processes: OsProcess[] }>('proc.list', {}, 60000)
  S.scanning = false
  if (r) {
    S.orphans = r.processes
    S.orphanSel = new Set()
  }
  invalidate('tool')
}

async function killSelected(): Promise<void> {
  for (const pid of S.orphanSel) {
    const r = await call<{ ok: boolean; message: string }>('proc.kill', { pid })
    if (r) flash(r.message, r.ok ? 'kill' : 'warning')
  }
  await scan()
}

async function freePort(): Promise<void> {
  const port = Number(S.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return showBanner('Enter a port from 1 to 65535.', 'warning')
  const r = await call<{ pids: number[]; message: string }>('port.free', { port }, 60000)
  if (r) {
    flash(r.message, r.pids.length ? 'plug' : 'info')
    if (r.pids.length) S.port = ''
    invalidate('tool')
  }
}

async function saveGroup(): Promise<void> {
  const name = (S.groupDraft ?? '').trim()
  const startup = prefs()?.startup ?? []
  if (!name) return showBanner('Give the group a name.', 'warning')
  const next = await call<Prefs>('group.save', { name, projects: startup })
  if (next && S.snap) {
    S.snap = { ...S.snap, prefs: next }
    S.groupDraft = null
    flash(`Saved group "${name}".`, 'rocket')
    invalidate()
  }
}

async function runProjectTests(p: ProjectInfo): Promise<void> {
  showTool('tests')
  const r = await call<{ scope: string }>('tests.run', { projectIds: [p.id] }, 60000)
  if (r) flash(`Running ${r.scope}…`, 'flask')
}

async function runAllTests(): Promise<void> {
  showTool('tests')
  const r = await call<{ scope: string }>('tests.run', {}, 60000)
  if (r) flash(`Running ${r.scope}…`, 'flask')
}

async function deleteGroup(name: string): Promise<void> {
  const next = await call<Prefs>('group.delete', { name })
  if (next && S.snap) {
    S.snap = { ...S.snap, prefs: next }
    if (S.target === `group:${name}`) S.target = ''
    invalidate()
  }
}

// ------------------------------------------------------------------ rendering infrastructure

type Region = 'toolbar' | 'banner' | 'explorer' | 'tool' | 'status' | 'menu'
const ALL: Region[] = ['toolbar', 'banner', 'explorer', 'tool', 'status', 'menu']
const dirty = new Set<Region>()
let frameRequested = false
const regions = {} as Record<Region, HTMLElement>
const renderers = {} as Record<Region, () => Child[]>

function invalidate(...which: Region[]): void {
  for (const r of which.length ? which : ALL) dirty.add(r)
  if (frameRequested) return
  frameRequested = true
  requestAnimationFrame(() => {
    frameRequested = false
    const now = [...dirty]
    dirty.clear()
    for (const r of now) swap(regions[r], renderers[r]())
    if (now.includes('tool')) followOutput()
  })
}

/** Replaces a region's content, keeping scroll positions and focus by data keys. */
function swap(container: HTMLElement, content: Child[]): void {
  const scroll = new Map<string, [number, number]>()
  container.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => scroll.set(el.dataset.scroll!, [el.scrollTop, el.scrollLeft]))
  const active = document.activeElement as HTMLElement | null
  const focusKey = active && container.contains(active) ? active.dataset.focus : undefined
  const range = active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] : null
  const nodes: Node[] = []
  const add = (c: Child): void => {
    if (c === null || c === undefined || c === false) return
    if (Array.isArray(c)) c.forEach(add)
    else nodes.push(typeof c === 'object' ? c : document.createTextNode(String(c)))
  }
  content.forEach(add)
  container.replaceChildren(...nodes)
  container.querySelectorAll<HTMLElement>('[data-scroll]').forEach((el) => {
    const s = scroll.get(el.dataset.scroll!)
    if (s) [el.scrollTop, el.scrollLeft] = s
  })
  if (focusKey) {
    const el = container.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)
    if (el) {
      el.focus({ preventScroll: true })
      if (range && el instanceof HTMLInputElement) el.setSelectionRange(range[0], range[1])
    }
  }
}

function followOutput(): void {
  if (S.tool !== 'output' || !S.follow) return
  const body = regions.tool.querySelector<HTMLElement>('[data-scroll="output"]')
  if (body) body.scrollTop = body.scrollHeight
}

function openMenu(x: number, y: number, items: MenuItem[]): void {
  S.menu = { x, y, items }
  invalidate('menu')
}

function closeMenu(): void {
  if (!S.menu) return
  S.menu = null
  invalidate('menu')
}

// ------------------------------------------------------------------ toolbar

const RIDS = ['win-x64', 'win-arm64', 'win-x86', 'linux-x64', 'linux-arm64', 'linux-musl-x64', 'osx-arm64', 'osx-x64']

function targetMenu(anchor: HTMLElement): void {
  const p = prefs()
  if (!p) return
  const r = anchor.getBoundingClientRect()
  const current = target()
  const runnable = projects().filter((x) => x.runnable)
  const startupCount = byRel(p.startup).length
  openMenu(r.left, r.bottom + 1, [
    { header: 'Startup item' },
    ...runnable.map((x) => ({
      label: x.name,
      icon: () => projectIcon(x),
      checked: current?.kind === 'project' && current.key === x.id,
      bold: isStartup(x),
      action: () => {
        S.target = x.id
        saveUi()
        invalidate('toolbar', 'status')
      }
    })),
    'sep',
    {
      label: `Multiple Startup Projects${startupCount ? ` (${startupCount})` : ''}`,
      icon: 'rocket',
      checked: current?.kind === 'startup' && startupCount > 1,
      disabled: startupCount === 0,
      action: () => {
        S.target = 'startup'
        saveUi()
        invalidate('toolbar')
      }
    },
    ...p.groups.map((g) => ({
      label: `Group: ${g.name}`,
      icon: 'rocket',
      checked: current?.key === `group:${g.name}`,
      action: () => {
        S.target = `group:${g.name}`
        saveUi()
        invalidate('toolbar')
      }
    })),
    'sep',
    {
      label: 'Save Startup Projects as Group…',
      disabled: startupCount === 0,
      action: () => {
        S.groupDraft = ''
        invalidate('explorer')
      }
    }
  ])
}

/** Visual Studio's MAUI pickers: the platform (target framework), then the device or simulator. */
function mauiPickers(p: ProjectInfo): Child[] {
  const fw = currentFramework(p)
  if (fw && (fw.platform === 'android' || fw.platform === 'ios')) ensureMaui()
  const devices = fw ? deviceOptions(fw.platform) : []
  const current = fw ? deviceValue(fw.platform) : ''
  return [
    h(
      'select',
      {
        class: 'combo',
        title: 'Platform (target framework) to run on',
        onChange: (e: Event) => void setFramework(p, (e.target as HTMLSelectElement).value)
      },
      fw ? null : h('option', { value: '', selected: true }, 'No platform'),
      frameworkOptions(p).map((o) => h('option', { value: o.value, selected: o.value === fw?.tfm, disabled: !!o.disabled }, o.label))
    ),
    fw && devices.length
      ? h(
          'select',
          {
            class: 'combo',
            title: fw.platform === 'android' ? 'Android device or emulator to deploy to' : 'iOS simulator',
            style: { maxWidth: '240px' },
            onChange: (e: Event) => void setDevice(fw.platform, (e.target as HTMLSelectElement).value)
          },
          devices.map((o) => h('option', { value: o.value, selected: o.value === current, disabled: !!o.disabled }, o.label))
        )
      : null,
    tb(fw ? PLATFORM_ICON[fw.platform] : 'device', 'Devices and wireless debugging', () => (devicesFor(p), showTool('maui')))
  ]
}

function renderToolbar(): Child[] {
  const p = prefs()
  const t = target()
  const live = liveHere()
  const building = !!activeBuild() || !!S.snap?.job
  const targetLive = !!t && t.projects.every((x) => isLive(runOf(x.id)))
  const single = t?.kind === 'project' ? t.projects[0] : null
  const profiles = single?.launchProfiles.filter((x) => x.runnable) ?? []
  const watchOn = !!t && t.projects.length > 0 && t.projects.every(watchOf)

  return [
    h('div', { class: 'grip' }),
    h(
      'select',
      {
        class: 'combo',
        title: 'Solution Configurations',
        disabled: !p,
        onChange: (e: Event) => void setPrefs({ configuration: (e.target as HTMLSelectElement).value as Prefs['configuration'] })
      },
      ['Debug', 'Release'].map((c) => h('option', { value: c, selected: p?.configuration === c }, c))
    ),
    h('input', {
      class: 'combo rid',
      title: 'Runtime identifier (Enter to apply)',
      placeholder: 'Any RID',
      list: 'orcanet-rids',
      value: p?.runtime ?? '',
      dataset: { focus: 'rid' },
      onChange: (e: Event) => void setPrefs({ runtime: (e.target as HTMLInputElement).value })
    }),
    h('datalist', { id: 'orcanet-rids' }, RIDS.map((r) => h('option', { value: r }))),
    sep(),
    tb('play', t ? `Start ${t.label}` : 'Start', startTarget, {
      label: h('span', { class: 'label' }, t?.label ?? 'Start'),
      cls: 'start',
      disabled: !t || targetLive,
      key: 'F5'
    }),
    (() => {
      const b = tb('caret-down', 'Select startup item', () => undefined, { cls: 'drop', disabled: !p })
      b.addEventListener('click', () => targetMenu(b))
      return b
    })(),
    single?.kind === 'maui'
      ? mauiPickers(single)
      : profiles.length > 1
      ? h(
          'select',
          {
            class: 'combo',
            title: 'Launch profile',
            onChange: (e: Event) =>
              void setPrefs({ profileByProject: { [single!.relPath]: (e.target as HTMLSelectElement).value } })
          },
          profiles.map((x) => h('option', { value: x.name, selected: profileOf(single!) === x.name }, x.name))
        )
      : null,
    tb('play-outline', 'Run in a new Orca terminal', () => single && call('run.terminal', { projectId: single.id }), {
      disabled: !single
    }),
    tb('flame', single?.kind === 'maui' ? 'Hot Reload (dotnet watch) is not used for MAUI apps here' : watchOn ? 'Hot Reload is on: runs use dotnet watch' : 'Hot Reload: run with dotnet watch', toggleWatch, {
      on: watchOn && single?.kind !== 'maui',
      disabled: !t || single?.kind === 'maui'
    }),
    tb('stop', 'Stop', stopAll, { disabled: !live.length, key: 'Shift+F5' }),
    tb('stop-all', "Stop All: every running instance of this workspace's apps, including copies started outside Orca Dot Net", () => stopInstances(), {
      disabled: !projects().some((x) => x.runnable)
    }),
    tb('restart', 'Restart', restartAll, { disabled: !live.length, key: 'Ctrl+Shift+F5' }),
    sep(),
    tb('build', `Build ${buildTargetFor()?.name ?? 'Solution'}`, () => build('build'), { disabled: building || !p, key: 'Ctrl+Shift+B' }),
    tb('rebuild', `Rebuild ${buildTargetFor()?.name ?? 'Solution'}`, () => build('rebuild'), { disabled: building || !p }),
    tb('clean', `Clean ${buildTargetFor()?.name ?? 'Solution'}`, () => build('clean'), { disabled: building || !p }),
    activeBuild() ? tb('stop', 'Cancel Build', () => call('build.cancel', {}), { key: 'Ctrl+Break' }) : null,
    sep(),
    tb('flask', 'Run All Tests', runAllTests, { disabled: building || !projects().some((x) => x.kind === 'test') })
  ]
}

// ------------------------------------------------------------------ banner

function renderBanner(): Child[] {
  if (!S.banner) return []
  return [
    h(
      'div',
      { class: `banner ${S.banner.tone}` },
      ic(S.banner.tone === 'error' ? 'error' : 'warning'),
      h('div', { class: 'text' }, S.banner.text),
      tb('close', 'Dismiss', () => {
        S.banner = null
        invalidate('banner')
      })
    )
  ]
}

// ------------------------------------------------------------------ solution explorer

type TreeRow = {
  key: string
  depth: number
  label: string
  detail?: string
  title?: string
  icon: () => Element
  expandable: boolean
  open: boolean
  kind: 'solution' | 'folder' | 'project' | 'props' | 'profile' | 'deps' | 'tfm' | 'sdk' | 'other' | 'note' | 'file' | 'dir' | 'workflows' | 'workspace'
  /** A file or folder on disk (file and dir rows). */
  path?: string
  project?: ProjectInfo
  solution?: SolutionInfo
  profile?: string
  runnableProfile?: boolean
}

const DEFAULT_OPEN = new Set(['solution', 'folder', 'other', 'workflows'])
const isOpen = (key: string, kind: TreeRow['kind']) => DEFAULT_OPEN.has(kind) !== S.toggled.has(key) || !!S.exSearch.trim()

function toggle(key: string): void {
  S.toggled.has(key) ? S.toggled.delete(key) : S.toggled.add(key)
  saveUi()
  invalidate('explorer')
}

function visibleProject(p: ProjectInfo): boolean {
  const q = S.exSearch.trim().toLowerCase()
  if (q && !p.name.toLowerCase().includes(q) && !p.relPath.toLowerCase().includes(q)) return false
  if (S.favOnly && !isFavorite(p) && !isLive(runOf(p.id))) return false
  return true
}

// -- files on disk (project folders, Properties, the workspace), listed by the worker on expand

/** Folder listings by path: the entries, 'loading', or why it could not be read. */
const dirCache = new Map<string, FileEntry[] | 'loading' | { error: string }>()

function loadDir(dir: string): void {
  if (dirCache.has(dir)) return
  dirCache.set(dir, 'loading')
  void tryCall<{ entries: FileEntry[]; truncated: boolean }>('files.list', { dir }, 30000).then((r) => {
    dirCache.set(dir, r.ok ? r.value.entries : { error: r.error })
    invalidate('explorer')
  })
}

const parentDir = (p: string) => p.replace(/[\\/][^\\/]*$/, '')

/** What the system file manager is called here, for "Open in File Explorer". */
const REVEAL_LABEL = /^Mac/i.test(navigator.platform) ? 'Reveal in Finder' : /^Win/i.test(navigator.platform) ? 'Open in File Explorer' : 'Open in File Manager'

/** Shows a file (selected in its folder) or a folder (opened) in the system file manager. */
const revealItem = (p: string): MenuItem => ({ label: REVEAL_LABEL, icon: 'folder-open', action: () => call('files.reveal', { path: p }) })
const joinPath = (dir: string, name: string) => `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`

/** File and folder rows; folders open only when the person opens them (not while searching). */
function fileRows(dir: string, depth: number, out: TreeRow[], opts: { skip?: (e: FileEntry) => boolean; quiet?: boolean } = {}): void {
  loadDir(dir)
  const listing = dirCache.get(dir)
  if (listing === 'loading' || listing === undefined) {
    if (!opts.quiet) out.push({ key: `fs-loading:${dir}`, depth, label: 'Loading…', icon: () => ic('running'), expandable: false, open: false, kind: 'note' })
    return
  }
  if (!Array.isArray(listing)) {
    if (!opts.quiet) out.push({ key: `fs-error:${dir}`, depth, label: listing.error, icon: () => ic('warning'), expandable: false, open: false, kind: 'note' })
    return
  }
  for (const e of listing) {
    if (opts.skip?.(e)) continue
    const key = `fs:${e.path}`
    if (e.dir) {
      const open = S.toggled.has(key)
      out.push({ key, depth, label: e.name, title: e.path, icon: () => ic(open ? 'folder-open' : 'folder'), expandable: true, open, kind: 'dir', path: e.path })
      if (open) fileRows(e.path, depth + 1, out)
    } else out.push({ key, depth, label: e.name, title: e.path, icon: () => fileIcon(e.name), expandable: false, open: false, kind: 'file', path: e.path })
  }
}

function fileIcon(name: string): Element {
  const n = name.toLowerCase()
  if (/\.(cs|fs|fsx|vb|razor|cshtml|xaml|ts|js|tsx|jsx|css|scss|html?)$/.test(n)) return ic('file-code')
  if (/\.(json|xml|props|targets|config|ya?ml|toml|editorconfig)$|^\.editorconfig$/.test(n)) return ic('file-json')
  if (/\.(cs|fs|vb)proj$|\.slnx?$/.test(n)) return ic('solution')
  if (/^dockerfile|\.dockerfile$/.test(n)) return ic('container')
  return ic('file')
}

function fileMenu(row: TreeRow): MenuItem[] {
  const p = row.path!
  const root = discovery()?.root ?? ''
  const rel = root && p.toLowerCase().startsWith(root.toLowerCase()) ? p.slice(root.length + 1).replace(/\\/g, '/') : p
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => flash('Copied.', 'copy'), () => flash(text, 'info', 10000))
  const refreshDir = (dir: string) => {
    for (const k of [...dirCache.keys()]) if (k === dir || k.startsWith(`${dir}\\`) || k.startsWith(`${dir}/`)) dirCache.delete(k)
    invalidate('explorer')
  }
  return [
    ...(row.kind === 'file' ? [{ label: 'Open', icon: 'go-to', bold: true, action: () => openFile(p) } as MenuItem] : []),
    ...(row.kind === 'dir' ? [{ label: row.open ? 'Collapse' : 'Expand', action: () => toggle(row.key) } as MenuItem] : []),
    { label: 'Refresh', icon: 'refresh', action: () => refreshDir(row.kind === 'dir' ? p : parentDir(p)) },
    'sep',
    revealItem(p),
    'sep',
    { label: 'Copy Full Path', icon: 'copy', action: () => copy(p) },
    { label: 'Copy Relative Path', action: () => copy(rel) }
  ]
}

function projectRows(p: ProjectInfo, depth: number, out: TreeRow[]): void {
  const key = `prj:${p.id}`
  const open = isOpen(key, 'project') && !S.exSearch.trim()
  out.push({
    key,
    depth,
    label: p.name,
    detail: p.targetFrameworks.join(', '),
    title: `${p.name}\n${KIND_LABEL[p.kind]} · ${p.sdk || 'SDK'}\n${p.relPath}`,
    icon: () => projectIcon(p),
    expandable: true,
    open,
    kind: 'project',
    project: p
  })
  if (!open) return
  const propsKey = `props:${p.id}`
  const propsOpen = isOpen(propsKey, 'props')
  out.push({ key: propsKey, depth: depth + 1, label: 'Properties', icon: () => ic('properties'), expandable: true, open: propsOpen, kind: 'props', project: p })
  if (propsOpen) {
    if (!p.launchProfiles.length)
      out.push({ key: `${propsKey}:none`, depth: depth + 2, label: 'No launch profiles', detail: 'launchSettings.json', icon: () => ic('profile'), expandable: false, open: false, kind: 'note' })
    for (const lp of p.launchProfiles)
      out.push({
        key: `${propsKey}:${lp.name}`,
        depth: depth + 2,
        label: lp.name,
        detail: lp.runnable ? (lp.applicationUrl?.split(';')[0] ?? lp.environment ?? '') : `${lp.commandName} (not supported by dotnet run)`,
        icon: () => ic('profile'),
        expandable: false,
        open: false,
        kind: 'profile',
        project: p,
        profile: lp.name,
        runnableProfile: lp.runnable
      })
    // The Properties folder's files (launchSettings.json, AssemblyInfo…), as Visual Studio merges them.
    fileRows(joinPath(parentDir(p.id), 'Properties'), depth + 2, out, { quiet: true })
  }
  const depsKey = `deps:${p.id}`
  const depsOpen = isOpen(depsKey, 'deps')
  out.push({ key: depsKey, depth: depth + 1, label: 'Dependencies', icon: () => ic('dependencies'), expandable: true, open: depsOpen, kind: 'deps', project: p })
  if (depsOpen) {
    for (const tfm of p.targetFrameworks)
      out.push({ key: `${depsKey}:${tfm}`, depth: depth + 2, label: tfm, detail: 'Framework', icon: () => ic('framework'), expandable: false, open: false, kind: 'tfm', project: p })
    if (p.sdk)
      out.push({ key: `${depsKey}:sdk`, depth: depth + 2, label: p.sdk.split(';').join(', '), detail: 'SDK', icon: () => ic('framework'), expandable: false, open: false, kind: 'sdk', project: p })
  }
  // The project's own files and folders. The project file is the node itself, Properties is above.
  const projectFile = p.id.split(/[\\/]/).pop()!.toLowerCase()
  fileRows(parentDir(p.id), depth + 1, out, { skip: (e) => e.name.toLowerCase() === projectFile || (e.dir && e.name.toLowerCase() === 'properties') })
}

type FolderTree = { folders: Map<string, FolderTree>; projects: ProjectInfo[]; files: string[] }

const newFolder = (): FolderTree => ({ folders: new Map(), projects: [], files: [] })

function folderRows(tree: FolderTree, keyBase: string, depth: number, out: TreeRow[]): void {
  for (const [name, sub] of [...tree.folders].sort(([a], [b]) => a.localeCompare(b))) {
    const visible: TreeRow[] = []
    const key = `${keyBase}/${name}`
    const open = isOpen(key, 'folder')
    if (open) folderRows(sub, key, depth + 1, visible)
    if (!hasVisible(sub)) continue
    out.push({ key, depth, label: name, icon: () => ic(open ? 'folder-open' : 'folder'), expandable: true, open, kind: 'folder' })
    out.push(...visible)
  }
  for (const p of tree.projects.sort((a, b) => a.name.localeCompare(b.name))) if (visibleProject(p)) projectRows(p, depth, out)
  // Solution Items: files the solution lists in this folder.
  for (const file of tree.files.filter(visibleFile)) {
    const name = file.split(/[\\/]/).pop()!
    out.push({ key: `item:${file}`, depth, label: name, title: file, icon: () => fileIcon(name), expandable: false, open: false, kind: 'file', path: file })
  }
}

function visibleFile(file: string): boolean {
  const q = S.exSearch.trim().toLowerCase()
  return !S.favOnly && (!q || file.toLowerCase().includes(q))
}

function hasVisible(tree: FolderTree): boolean {
  return tree.projects.some(visibleProject) || tree.files.some(visibleFile) || [...tree.folders.values()].some(hasVisible)
}

function buildRows(d: Discovery): TreeRow[] {
  const out: TreeRow[] = []
  for (const sln of d.solutions) {
    const key = `sln:${sln.id}`
    const open = isOpen(key, 'solution')
    const list = sln.projectIds.map((id) => d.projects.find((p) => p.id === id)).filter((p): p is ProjectInfo => !!p)
    out.push({
      key,
      depth: 0,
      label: `Solution '${sln.name.replace(/\.slnx?$/i, '')}' (${list.length} of ${list.length} projects)`,
      title: sln.relPath,
      icon: () => ic('solution'),
      expandable: true,
      open,
      kind: 'solution',
      solution: sln
    })
    if (!open) continue
    const tree = newFolder()
    const nodeOf = (folder: string): FolderTree => {
      let node = tree
      for (const part of folder.split('/').filter(Boolean)) {
        if (!node.folders.has(part)) node.folders.set(part, newFolder())
        node = node.folders.get(part)!
      }
      return node
    }
    for (const p of list) nodeOf(sln.folders?.[p.id] ?? '').projects.push(p)
    for (const item of sln.items ?? []) nodeOf(item.folder).files.push(item.file)
    folderRows(tree, key, 1, out)
  }
  const loose = d.looseProjectIds.map((id) => d.projects.find((p) => p.id === id)).filter((p): p is ProjectInfo => !!p)
  if (loose.length) {
    if (d.solutions.length) {
      const key = 'other'
      const open = isOpen(key, 'other')
      if (loose.some(visibleProject)) {
        out.push({ key, depth: 0, label: 'Projects outside a solution', icon: () => ic(open ? 'folder-open' : 'folder'), expandable: true, open, kind: 'other' })
        if (open) for (const p of loose) if (visibleProject(p)) projectRows(p, 1, out)
      }
    } else for (const p of loose) if (visibleProject(p)) projectRows(p, 0, out)
  }
  // GitHub Actions workflows (.github/workflows), titled by their `name:`.
  const workflows = (d.workflows ?? []).filter((w) => visibleFile(w.relPath) || (!!w.name && visibleFile(w.name)))
  if (workflows.length) {
    const key = 'workflows'
    const open = isOpen(key, 'workflows')
    out.push({ key, depth: 0, label: 'GitHub Workflows', detail: '.github/workflows', icon: () => ic('workflow'), expandable: true, open, kind: 'workflows' })
    if (open)
      for (const w of workflows) {
        const name = w.relPath.split('/').pop()!
        out.push({ key: `wf:${w.file}`, depth: 1, label: name, detail: w.name ?? '', title: w.file, icon: () => ic('workflow'), expandable: false, open: false, kind: 'file', path: w.file })
      }
  }
  // Every other file of the workspace, as a folder view (not while searching or filtering).
  if (!S.exSearch.trim() && !S.favOnly) {
    const key = 'workspace-files'
    const open = S.toggled.has(key)
    out.push({ key, depth: 0, label: 'Workspace Files', detail: d.workspaceName, title: d.root, icon: () => ic(open ? 'folder-open' : 'folder'), expandable: true, open, kind: 'workspace', path: d.root })
    if (open) fileRows(d.root, 1, out)
  }
  return out
}

function runChip(run: RunInfo | undefined): Child {
  if (!run) return null
  if (!isLive(run) && run.status !== 'crashed') return null
  const port = run.urls[0]?.match(/:(\d+)\/?$/)?.[1]
  const title =
    `${STATUS_LABEL[run.status]}${run.pid ? ` · pid ${run.pid}` : ''}${run.target ? `\n${run.target}` : ''}${run.urls.length ? `\n${run.urls.join('\n')}` : ''}` +
    `${run.lastError ? `\n${run.lastError}` : ''}`
  return h(
    'span',
    { class: `chip ${run.status}`, title },
    h('span', { class: 'dot' }),
    run.status === 'running' && port
      ? h(
          'a',
          {
            href: '#',
            onClick: (e: MouseEvent) => {
              e.preventDefault()
              e.stopPropagation()
              void openUrl(run.urls[0])
            }
          },
          `:${port}`
        )
      : run.status === 'waiting'
        ? 'Waiting'
        : STATUS_LABEL[run.status]
  )
}

async function openUrl(url: string): Promise<void> {
  const fixed = url.replace(/:\/\/(\+|\*|0\.0\.0\.0|\[::\])/, '://localhost')
  // URLs come from repository files (launchSettings.json, .http files): only web pages are opened,
  // never file:, javascript: or a custom protocol handler.
  let protocol = ''
  try {
    protocol = new URL(fixed).protocol
  } catch {
    // Not a URL at all.
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    showBanner(`Not opening ${fixed.slice(0, 120)}: only http and https links are opened.`, 'warning')
    return
  }
  try {
    await frame().shell?.openExternal(fixed)
  } catch (error) {
    showBanner(error instanceof Error ? error.message : String(error), 'warning')
  }
}

function projectMenu(p: ProjectInfo): MenuItem[] {
  const run = runOf(p.id)
  const live = isLive(run)
  const profiles = p.launchProfiles.filter((x) => x.runnable)
  const items: MenuItem[] = []
  if (p.runnable) {
    items.push(
      { label: 'Start', icon: 'play', disabled: live, action: () => start(p) },
      ...(p.kind === 'maui' ? [] : [{ label: 'Start with Hot Reload', icon: 'flame', disabled: live, action: () => start(p, true) }]),
      { label: 'Run in Terminal', icon: 'terminal', action: () => call('run.terminal', { projectId: p.id }) },
      { label: 'Stop', icon: 'stop', disabled: !live, action: () => stop(p.id) },
      { label: 'Stop all App Instances', icon: 'stop-all', action: () => stopInstances([p]) },
      { label: 'Restart', icon: 'restart', disabled: !live, action: () => restart(p.id) },
      'sep'
    )
  }
  items.push(
    { label: 'Build', icon: 'build', disabled: !!activeBuild(), action: () => build('build', p.id, p.name) },
    { label: 'Rebuild', icon: 'rebuild', disabled: !!activeBuild(), action: () => build('rebuild', p.id, p.name) },
    { label: 'Clean', icon: 'clean', disabled: !!activeBuild(), action: () => build('clean', p.id, p.name) },
    { label: 'Restore Packages', icon: 'restore', disabled: !!activeBuild(), action: () => build('restore', p.id, p.name) },
    ...(p.kind !== 'test' ? [{ label: 'Publish…', icon: 'publish', action: () => (publishProject(p.id), showTool('publish')) }] : []),
    'sep'
  )
  if (p.runnable) {
    items.push(
      { label: 'Set as Startup Project', icon: 'rocket', action: () => setStartup(p) },
      { label: isStartup(p) ? 'Remove from Startup Projects' : 'Add to Startup Projects', checked: isStartup(p), action: () => togglePref('startup', p) }
    )
    if (p.kind === 'maui') {
      const fw = currentFramework(p)
      items.push({ header: 'Platform' })
      for (const o of frameworkOptions(p))
        items.push({ label: o.label, icon: PLATFORM_ICON[o.platform], checked: fw?.tfm === o.value, disabled: !!o.disabled, action: () => setFramework(p, o.value) })
    } else if (profiles.length > 1) {
      items.push({ header: 'Launch profile' })
      for (const lp of profiles)
        items.push({ label: lp.name, checked: profileOf(p) === lp.name, action: () => setPrefs({ profileByProject: { [p.relPath]: lp.name } }) })
    }
    items.push('sep')
  }
  if (p.kind === 'test')
    items.push(
      { label: 'Run Tests', icon: 'flask', disabled: !!S.snap?.job, action: () => runProjectTests(p) },
      'sep'
    )
  items.push(
    { label: 'Manage NuGet Packages…', icon: 'package', action: () => showTool('nuget') },
    ...(p.packages.some((x) => /EntityFrameworkCore/i.test(x))
      ? [{ label: 'EF Core Migrations…', icon: 'database', action: () => setPrefs({ efProject: p.relPath }).then(() => showTool('ef')) }]
      : []),
    ...(p.runnable ? [{ label: p.userSecretsId ? 'Manage User Secrets…' : 'Environment and User Secrets…', icon: 'key', action: () => showTool('env') }] : []),
    ...(['web', 'blazor', 'aspire'].includes(p.kind) ? [{ label: 'Endpoints', icon: 'globe', action: () => showTool('endpoints') }] : []),
    ...(p.kind === 'maui' ? [{ label: 'Devices and Wireless Debugging…', icon: 'device', action: () => (devicesFor(p), showTool('maui')) }] : []),
    'sep',
    { label: 'Add New Item…', icon: 'new-item', action: () => (newItemIn(p), showTool('scaffold')) },
    { label: 'Project References…', icon: 'reference', action: () => (referencesOf(p.id), showTool('scaffold')) },
    ...(p.kind === 'aspire' || ['web', 'worker', 'console', 'blazor'].includes(p.kind) ? [{ label: p.kind === 'aspire' ? 'Aspire Resources…' : 'Containers…', icon: p.kind === 'aspire' ? 'aspire2' : 'container', action: () => showTool('containers') }] : []),
    ...(live ? [{ label: 'Diagnostics (Counters, Trace, Dump)…', icon: 'chart', action: () => (diagnose(p.id), showTool('diag')) }] : []),
    'sep',
    revealItem(p.id),
    'sep',
    { label: isFavorite(p) ? 'Remove from Favorites' : 'Add to Favorites', icon: isFavorite(p) ? 'star' : 'star-outline', action: () => togglePref('favorites', p) },
    { label: 'View Output', icon: 'output-pane', disabled: !run && !S.logs[p.id]?.length, action: () => showOutput(p.id) }
  )
  return items
}

function solutionMenu(sln: SolutionInfo): MenuItem[] {
  const busy = !!activeBuild()
  const p = prefs()
  const startupCount = byRel(p?.startup ?? []).length
  return [
    { label: 'Build Solution', icon: 'build', key: 'Ctrl+Shift+B', disabled: busy, action: () => build('build', sln.id, sln.name) },
    { label: 'Rebuild Solution', icon: 'rebuild', disabled: busy, action: () => build('rebuild', sln.id, sln.name) },
    { label: 'Clean Solution', icon: 'clean', disabled: busy, action: () => build('clean', sln.id, sln.name) },
    { label: 'Restore NuGet Packages', icon: 'restore', disabled: busy, action: () => build('restore', sln.id, sln.name) },
    'sep',
    { label: 'Check Formatting', icon: 'format', disabled: busy, action: () => build('format-check', sln.id, sln.name) },
    { label: 'Format Document Set (dotnet format)', icon: 'format', disabled: busy, action: () => build('format-fix', sln.id, sln.name) },
    'sep',
    { label: 'Run All Tests', icon: 'flask', disabled: busy || !!S.snap?.job || !projects().some((x) => x.kind === 'test'), action: runAllTests },
    { label: 'Manage NuGet Packages for Solution…', icon: 'package', action: () => showTool('nuget') },
    { label: 'Add New Project…', icon: 'new-item', action: () => (newProjectIn(sln.id), showTool('scaffold')) },
    { label: 'Worktrees and Agents…', icon: 'branch', action: () => showTool('worktrees') },
    revealItem(sln.id),
    'sep',
    { label: `Start Startup Projects${startupCount ? ` (${startupCount})` : ''}`, icon: 'play', disabled: !startupCount, action: async () => {
      S.target = 'startup'
      await startTarget()
    } },
    { label: 'Save Startup Projects as Group…', icon: 'rocket', disabled: !startupCount, action: () => {
      S.groupDraft = ''
      invalidate('explorer')
    } },
    ...(p?.groups ?? []).map((g) => ({ label: `Delete Group '${g.name}'`, icon: 'close', action: () => deleteGroup(g.name) })),
    'sep',
    { label: 'Stop', icon: 'stop', disabled: !liveHere().length, action: stopAll },
    { label: 'Stop All App Instances', icon: 'stop-all', disabled: !projects().some((x) => x.runnable), action: () => stopInstances() }
  ]
}

function rowMenu(row: TreeRow): MenuItem[] {
  if ((row.kind === 'file' || row.kind === 'dir' || row.kind === 'workspace') && row.path) return fileMenu(row)
  if (row.kind === 'solution' && row.solution) return solutionMenu(row.solution)
  if (row.kind === 'project' && row.project) return projectMenu(row.project)
  if (row.kind === 'props' && row.project) return [revealItem(joinPath(parentDir(row.project.id), 'Properties'))]
  if (row.kind === 'workflows' && discovery()?.root) return [revealItem(joinPath(joinPath(discovery()!.root, '.github'), 'workflows'))]
  if (row.kind === 'profile' && row.project && row.profile)
    return [
      {
        label: 'Use This Profile',
        icon: 'check',
        disabled: !row.runnableProfile,
        action: () => setPrefs({ profileByProject: { [row.project!.relPath]: row.profile! } })
      },
      { label: `Start ${row.project.name} with '${row.profile}'`, icon: 'play', disabled: !row.runnableProfile || isLive(runOf(row.project.id)), action: () => call('run.start', { projectId: row.project!.id, profile: row.profile }).then(() => showOutput(row.project!.id)) }
    ]
  return []
}

function activate(row: TreeRow): void {
  if (row.kind === 'file' && row.path) {
    void openFile(row.path)
    return
  }
  if (row.kind === 'profile' && row.project && row.profile && row.runnableProfile) {
    void setPrefs({ profileByProject: { [row.project.relPath]: row.profile } })
    return
  }
  if (row.expandable) toggle(row.key)
}

let rows: TreeRow[] = []

function renderExplorer(): Child[] {
  const d = discovery()
  const problem = S.snap?.problem
  rows = d ? buildRows(d) : []
  const header = h(
    'div',
    { class: 'title' },
    h('span', { class: 'name' }, 'Solution Explorer'),
    tb('collapse-all', 'Collapse All', () => {
      for (const r of rows) if (r.open && r.expandable) (DEFAULT_OPEN.has(r.kind) ? S.toggled.add(r.key) : S.toggled.delete(r.key))
      saveUi()
      invalidate('explorer')
    }),
    tb(S.favOnly ? 'star' : 'star-outline', 'Show favorites and running projects only', () => {
      S.favOnly = !S.favOnly
      saveUi()
      invalidate('explorer')
    }, { on: S.favOnly }),
    tb('refresh', 'Refresh (rescan the workspace)', () => refresh(true))
  )
  const search = h(
    'div',
    { class: 'subbar' },
    h('input', {
      class: 'search',
      type: 'search',
      placeholder: 'Search Solution Explorer (Ctrl+;)',
      value: S.exSearch,
      dataset: { focus: 'exsearch' },
      onInput: (e: Event) => {
        S.exSearch = (e.target as HTMLInputElement).value
        invalidate('explorer')
      }
    })
  )
  const groupForm =
    S.groupDraft !== null
      ? h(
          'div',
          { class: 'inline-form' },
          ic('rocket'),
          h('input', {
            class: 'search',
            placeholder: `Group name for ${prefs()?.startup.length ?? 0} startup projects`,
            value: S.groupDraft,
            dataset: { focus: 'group' },
            autofocus: true,
            onInput: (e: Event) => (S.groupDraft = (e.target as HTMLInputElement).value),
            onKeydown: (e: KeyboardEvent) => {
              if (e.key === 'Enter') void saveGroup()
              if (e.key === 'Escape') {
                S.groupDraft = null
                invalidate('explorer')
              }
            }
          }),
          tb('check', 'Save group', saveGroup),
          tb('close', 'Cancel', () => {
            S.groupDraft = null
            invalidate('explorer')
          })
        )
      : null

  let body: Child
  if (!S.snap) body = h('div', { class: 'empty' }, S.loading ? 'Loading solution…' : '')
  else if (!d || !d.projects.length)
    body = h('div', { class: 'empty' }, h('div', { class: 'big' }, 'No .NET projects'), problem ?? 'Open a folder with a .sln, .slnx or project file.')
  else if (!rows.length) body = h('div', { class: 'empty' }, 'No projects match.')
  else
    body = h(
      'div',
      { class: 'tree', role: 'tree' },
      rows.map((row) => renderRow(row))
    )

  const tree = h(
    'div',
    {
      class: 'body',
      tabIndex: 0,
      dataset: { scroll: 'tree', focus: 'tree' },
      onKeydown: onTreeKey
    },
    body
  )
  const warnings = d?.warnings.length
    ? h('div', { class: 'banner warning' }, ic('warning'), h('div', { class: 'text' }, d.warnings.slice(0, 3).join('\n')))
    : null
  setTimeout(() => {
    const el = groupForm?.querySelector('input')
    if (el && document.activeElement !== el && S.groupDraft === '') el.focus()
  })
  return [header, search, groupForm, warnings, tree]
}

function renderRow(row: TreeRow): HTMLElement {
  const p = row.project
  const run = row.kind === 'project' && p ? runOf(p.id) : undefined
  const live = isLive(run)
  const activeProfile = row.kind === 'profile' && p ? profileOf(p) === row.profile : false
  const el = h(
    'div',
    {
      class: `row ${S.selected === row.key ? 'sel' : ''}`,
      role: 'treeitem',
      'aria-expanded': row.expandable ? String(row.open) : null,
      title: row.title,
      style: { paddingLeft: `${4 + row.depth * 14}px` },
      onClick: () => {
        S.selected = row.key
        invalidate('explorer', 'toolbar')
      },
      onDblclick: () => activate(row),
      onContextmenu: (e: MouseEvent) => {
        e.preventDefault()
        S.selected = row.key
        invalidate('explorer', 'toolbar')
        const items = rowMenu(row)
        if (items.length) openMenu(e.clientX, e.clientY, items)
      }
    },
    h(
      'span',
      {
        class: 'twisty',
        onClick: (e: MouseEvent) => {
          if (!row.expandable) return
          e.stopPropagation()
          toggle(row.key)
        }
      },
      row.expandable ? ic(row.open ? 'chevron-down' : 'chevron-right') : null
    ),
    row.icon(),
    h('span', { class: `label ${p && row.kind === 'project' && isStartup(p) ? 'startup' : ''}` }, row.label),
    row.kind === 'project' && p && isFavorite(p) ? ic('star') : null,
    activeProfile ? ic('check', 'check') : null,
    row.detail ? h('span', { class: 'detail' }, row.detail) : null,
    h('span', { class: 'fill' }),
    runChip(run),
    row.kind === 'project' && p
      ? h(
          'span',
          { class: 'actions' },
          p.runnable && !live ? tb('play', `Start ${p.name}`, () => start(p)) : null,
          p.runnable && live ? tb('restart', `Restart ${p.name}`, () => restart(p.id)) : null,
          p.runnable && live ? tb('stop', `Stop ${p.name}`, () => stop(p.id)) : null,
          !p.runnable ? tb('build', `Build ${p.name}`, () => build('build', p.id, p.name), { disabled: !!activeBuild() }) : null
        )
      : null
  )
  el.dataset.key = row.key
  return el
}

function onTreeKey(e: KeyboardEvent): void {
  const i = rows.findIndex((r) => r.key === S.selected)
  const row = rows[i]
  const select = (r: TreeRow | undefined) => {
    if (!r) return
    S.selected = r.key
    invalidate('explorer', 'toolbar')
    requestAnimationFrame(() => regions.explorer.querySelector(`.row.sel`)?.scrollIntoView({ block: 'nearest' }))
  }
  switch (e.key) {
    case 'ArrowDown':
      select(rows[Math.min(rows.length - 1, i + 1)] ?? rows[0])
      break
    case 'ArrowUp':
      select(rows[Math.max(0, i - 1)])
      break
    case 'Home':
      select(rows[0])
      break
    case 'End':
      select(rows[rows.length - 1])
      break
    case 'ArrowRight':
      if (row?.expandable && !row.open) toggle(row.key)
      else select(rows[i + 1])
      break
    case 'ArrowLeft':
      if (row?.expandable && row.open) toggle(row.key)
      else if (row) select([...rows.slice(0, i)].reverse().find((r) => r.depth < row.depth))
      break
    case 'Enter':
      if (row?.kind === 'project' && row.project?.runnable && !isLive(runOf(row.project.id))) void start(row.project)
      else if (row) activate(row)
      break
    case 'ContextMenu':
    case 'F10':
      if (e.key === 'F10' && !e.shiftKey) return
      if (row) {
        const el = regions.explorer.querySelector<HTMLElement>('.row.sel')
        const r = el?.getBoundingClientRect()
        const items = rowMenu(row)
        if (items.length) openMenu((r?.left ?? 0) + 24, r?.bottom ?? 0, items)
      }
      break
    default:
      return
  }
  e.preventDefault()
}

// ------------------------------------------------------------------ tool windows

const TOOL_TITLE: Record<string, string> = { errors: 'Error List', output: 'Output', processes: 'Processes' }

function showTool(id: Tool): void {
  S.tool = id
  saveUi()
  if (id === 'output') S.follow = true
  moduleOf(id)?.onShow?.()
  invalidate('tool')
}

function renderTool(): Child[] {
  const errors = errorsCount()
  const live = (S.snap?.runs ?? []).filter(isLive).length
  const mod = moduleOf(S.tool)
  const content = mod ? mod.render() : S.tool === 'errors' ? errorList() : S.tool === 'processes' ? processesWindow() : outputWindow()
  const tabs: [Tool, string, string, { count: number; tone: string } | null][] = [
    ['errors', 'error-list', 'Error List', errors ? { count: errors, tone: 'red' } : null],
    ['output', 'output-pane', 'Output', null],
    ['processes', 'process', 'Processes', live ? { count: live, tone: 'green' } : null],
    ...MODULES.map((m) => [m.id, m.icon, m.label, m.badge?.() ?? null] as [Tool, string, string, { count: number; tone: string } | null])
  ]
  const strip = h(
    'div',
    { class: 'tabs', role: 'tablist' },
    tabs.map(([id, iconName, label, badge]) =>
      h(
        'button',
        {
          class: `tab ${S.tool === id ? 'on' : ''}`,
          role: 'tab',
          title: moduleOf(id)?.title ?? TOOL_TITLE[id] ?? label,
          'aria-selected': String(S.tool === id),
          onClick: () => showTool(id)
        },
        ic(iconName),
        label,
        badge ? h('span', { class: `count ${badge.tone === 'red' ? '' : badge.tone}` }, String(badge.count)) : null
      )
    )
  )
  const title = mod?.title ?? TOOL_TITLE[S.tool] ?? 'Output'
  return [h('div', { class: 'title' }, h('span', { class: 'name' }, title)), ...content, strip]
}

// -- Error List

const SEV_ORDER = { error: 0, warning: 1 } as const

function errorList(): Child[] {
  const all = S.snap?.diagnostics ?? []
  const q = S.errSearch.trim().toLowerCase()
  let shown = all
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => (d.severity === 'error' ? S.showErrors : S.showWarnings))
    .filter(({ d }) => !q || `${d.code} ${d.message} ${d.file ?? ''} ${d.project ?? ''}`.toLowerCase().includes(q))
  const { col, dir } = S.errSort
  const val = (d: Diagnostic): string | number =>
    col === 'code' ? d.code : col === 'desc' ? d.message : col === 'project' ? baseName(d.project ?? '') : col === 'file' ? baseName(d.file ?? '') : col === 'line' ? d.line ?? 0 : SEV_ORDER[d.severity]
  shown = [...shown].sort((a, b) => {
    const x = val(a.d)
    const y = val(b.d)
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir
  })
  const from = S.snap?.diagnosticsFrom
  const last = S.snap?.builds.find((b) => b.id === from)
  const scope =
    from === 'run: tests'
      ? 'Building the test projects'
      : from?.startsWith('run:')
        ? `Starting ${from.slice(5)}`
        : last
          ? `${ACTION_LABEL[last.action]} ${last.targetName}`
          : 'No build yet'

  const bar = h(
    'div',
    { class: 'subbar' },
    h('span', { class: 'label', title: 'Where these came from' }, scope),
    sep(),
    tb('error', 'Show errors', () => {
      S.showErrors = !S.showErrors
      saveUi()
      invalidate('tool')
    }, { label: `${errorsCount()} Error${errorsCount() === 1 ? '' : 's'}`, on: S.showErrors, cls: 'filter-btn' }),
    tb(() => icon('warning', 'warn'), 'Show warnings', () => {
      S.showWarnings = !S.showWarnings
      saveUi()
      invalidate('tool')
    }, { label: `${warningsCount()} Warning${warningsCount() === 1 ? '' : 's'}`, on: S.showWarnings, cls: 'filter-btn' }),
    sep(),
    h('input', {
      class: 'search',
      type: 'search',
      placeholder: 'Search Error List',
      value: S.errSearch,
      dataset: { focus: 'errsearch' },
      onInput: (e: Event) => {
        S.errSearch = (e.target as HTMLInputElement).value
        invalidate('tool')
      }
    }),
    tb('agent', 'Send errors to the agent in this workspace', sendDiagnostics, { label: 'Send to agent', disabled: !errorsCount() })
  )

  const head = (key: string, label: string, cls = '') =>
    h(
      'th',
      {
        class: `sort ${cls}`,
        onClick: () => {
          S.errSort = { col: key, dir: S.errSort.col === key ? -S.errSort.dir : 1 }
          invalidate('tool')
        }
      },
      label,
      S.errSort.col === key ? (S.errSort.dir > 0 ? ' ▴' : ' ▾') : ''
    )

  const table = shown.length
    ? h(
        'table',
        { class: 'grid' },
        h(
          'colgroup',
          null,
          h('col', { style: { width: '26px' } }),
          h('col', { style: { width: '62px' } }),
          h('col'),
          h('col', { style: { width: '17%' } }),
          h('col', { style: { width: '19%' } }),
          h('col', { style: { width: '42px' } })
        ),
        h('thead', null, h('tr', null, head('sev', ''), head('code', 'Code'), head('desc', 'Description'), head('project', 'Project'), head('file', 'File'), head('line', 'Line', 'num'))),
        h(
          'tbody',
          null,
          shown.slice(0, 1000).map(({ d, i }) =>
            h(
              'tr',
              {
                class: S.errSel === i ? 'sel' : '',
                title: `${d.code}: ${d.message}${d.file ? `\n${d.file}${d.line ? `(${d.line},${d.column ?? 1})` : ''}` : ''}`,
                onClick: () => {
                  S.errSel = i
                  invalidate('tool')
                },
                onDblclick: () => d.file && void openFile(d.file)
              },
              h('td', { class: 'ic-cell' }, d.severity === 'error' ? ic('error') : icon('warning', 'warn')),
              h('td', null, d.code),
              h('td', { class: 'wrap' }, d.message),
              h('td', { class: 'muted' }, d.project ? baseName(d.project).replace(/\.(cs|fs|vb)proj$/i, '') : ''),
              h('td', { class: 'muted' }, d.file ? baseName(d.file) : ''),
              h('td', { class: 'num muted' }, d.line ?? '')
            )
          )
        )
      )
    : h(
        'div',
        { class: 'empty' },
        all.length ? 'Nothing matches the filters.' : from ? h('span', null, ic('check', ''), ' No errors or warnings.') : 'Build the solution (Ctrl+Shift+B) to see errors and warnings here.'
      )
  return [bar, h('div', { class: 'body', dataset: { scroll: 'errors' } }, table)]
}

// -- Output

const TOOL_SOURCES: Record<string, string> = {
  [TEST_SOURCE]: 'Tests',
  [NUGET_SOURCE]: 'Package Manager',
  [EF_SOURCE]: 'Entity Framework',
  [SCAFFOLD_SOURCE]: 'Scaffolding',
  [DOCKER_SOURCE]: 'Docker',
  [DIAG_SOURCE]: 'Diagnostics',
  [PUBLISH_SOURCE]: 'Publish',
  [MAUI_SOURCE]: 'Devices (adb)'
}

/** A log source's name: a project, a tool, a container's `docker logs`, or a device's logcat. */
const sourceLabel = (id: string): string =>
  projectById(id)?.name ??
  runOf(id)?.projectName ??
  (id.startsWith('container:') ? `Container ${id.slice(10)}` : id.startsWith('logcat:') ? `Logcat ${id.slice(7)}` : baseName(id))

function sources(): { value: string; label: string }[] {
  const ids = new Set<string>([
    ...(S.snap?.runs ?? []).map((r) => r.projectId),
    ...Object.keys(S.logs).filter((k) => k !== BUILD_SOURCE && !(k in TOOL_SOURCES) && S.logs[k]?.length)
  ])
  const list = [{ value: BUILD_SOURCE, label: 'Build' }]
  for (const [value, label] of Object.entries(TOOL_SOURCES)) if (S.logs[value]?.length || S.outSource === value) list.push({ value, label })
  for (const id of ids) list.push({ value: id, label: sourceLabel(id) })
  if (S.outSource && !list.some((s) => s.value === S.outSource))
    list.push({ value: S.outSource, label: sourceLabel(S.outSource) })
  return list
}

function headSeq(lines: LogLine[], seq: number): number {
  let i = lines.findIndex((l) => l.seq === seq)
  while (i > 0 && lines[i].cont) i--
  return i >= 0 ? lines[i].seq : seq
}

function outputWindow(): Child[] {
  const source = S.outSource
  const lines = S.logs[source] ?? []
  const q = S.outSearch.trim().toLowerCase()
  const shown = lines
    .filter((l) => passesLevel(l.level, S.outLevel) && (!q || l.text.toLowerCase().includes(q) || (l.category ?? '').toLowerCase().includes(q)))
    .slice(-1500)
  const sel = S.selLine
  const selEntry = new Set<number>()
  if (sel !== null) {
    const i = lines.findIndex((l) => l.seq === sel)
    if (i >= 0) {
      selEntry.add(lines[i].seq)
      for (let j = i + 1; j < lines.length && lines[j].cont; j++) selEntry.add(lines[j].seq)
    }
  }
  const pins = (S.snap?.pins ?? []).filter((p) => p.source === source)

  const bar = h(
    'div',
    { class: 'subbar' },
    h('span', { class: 'label' }, 'Show output from:'),
    h(
      'select',
      {
        class: 'combo',
        onChange: (e: Event) => showOutput((e.target as HTMLSelectElement).value)
      },
      sources().map((s) => h('option', { value: s.value, selected: s.value === source }, s.label))
    ),
    h(
      'select',
      {
        class: 'combo',
        title: 'Minimum level',
        onChange: (e: Event) => {
          S.outLevel = (e.target as HTMLSelectElement).value as Level
          saveUi()
          invalidate('tool')
        }
      },
      (
        [
          ['all', 'All'],
          ['info', 'Info+'],
          ['warn', 'Warnings+'],
          ['error', 'Errors']
        ] as [Level, string][]
      ).map(([v, l]) => h('option', { value: v, selected: S.outLevel === v }, l))
    ),
    h('input', {
      class: 'search',
      type: 'search',
      placeholder: 'Find in output',
      value: S.outSearch,
      dataset: { focus: 'outsearch' },
      onInput: (e: Event) => {
        S.outSearch = (e.target as HTMLInputElement).value
        invalidate('tool')
      }
    }),
    sep(),
    tb('go-to', 'Go to the source location of the selected entry', async () => {
      if (sel === null) return
      const loc = await entryLocation(source, sel)
      loc ? void openFile(loc.file) : flash('The selected entry has no file location.', 'info')
    }, { disabled: sel === null }),
    tb('pin', 'Pin the selected entry', () => sel !== null && pin(source, sel), { disabled: sel === null }),
    tb('agent', 'Send the selected entry to the agent', () => sel !== null && sendEntry(source, sel), { disabled: sel === null }),
    sep(),
    tb('clear', 'Clear All', async () => {
      await call('logs.clear', { source })
      S.logs[source] = []
      S.selLine = null
      invalidate('tool')
    }, { disabled: !lines.length }),
    tb('wrap', 'Toggle Word Wrap', () => {
      S.wrap = !S.wrap
      saveUi()
      invalidate('tool')
    }, { on: S.wrap }),
    tb('scroll-lock', S.follow ? 'Scroll lock off: following new output' : 'Scroll lock on', () => {
      S.follow = !S.follow
      invalidate('tool')
    }, { on: !S.follow })
  )

  const pinBar = pins.length
    ? h(
        'div',
        { class: 'pins' },
        pins.map((p) =>
          h(
            'div',
            { class: 'pin', title: p.text },
            ic('pin'),
            h('span', { class: 'muted' }, clock(p.at)),
            h('span', { class: `msg ${p.level}` }, p.text.split('\n')[0]),
            tb('agent', 'Send to agent', () => sendEntry(p.source, p.seq)),
            tb('close', 'Unpin', () => unpin(p.source, p.seq))
          )
        )
      )
    : null

  const body = h(
    'div',
    {
      class: `body output ${S.wrap ? 'wrap' : ''}`,
      dataset: { scroll: 'output' },
      onScroll: (e: Event) => {
        const el = e.currentTarget as HTMLElement
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 6
        if (atBottom !== S.follow) {
          S.follow = atBottom
          invalidate('tool')
        }
      }
    },
    shown.length
      ? shown.map((l) =>
          h(
            'div',
            {
              class: `line ${l.stream === 'sys' ? 'sys' : l.level} ${l.cont ? 'cont' : ''} ${selEntry.has(l.seq) ? 'sel' : ''}`,
              onClick: () => {
                S.selLine = headSeq(lines, l.seq)
                invalidate('tool')
              },
              onDblclick: async () => {
                const loc = await entryLocation(source, headSeq(lines, l.seq))
                if (loc) void openFile(loc.file)
              },
              onContextmenu: (e: MouseEvent) => {
                e.preventDefault()
                const seq = headSeq(lines, l.seq)
                S.selLine = seq
                invalidate('tool')
                openMenu(e.clientX, e.clientY, [
                  { label: 'Send to Agent', icon: 'agent', action: () => sendEntry(source, seq) },
                  { label: 'Pin', icon: 'pin', action: () => pin(source, seq) },
                  { label: 'Go To Location', icon: 'go-to', action: async () => {
                    const loc = await entryLocation(source, seq)
                    loc ? void openFile(loc.file) : flash('This entry has no file location.', 'info')
                  } },
                  'sep',
                  { label: 'Clear All', icon: 'clear', action: async () => {
                    await call('logs.clear', { source })
                    S.logs[source] = []
                    invalidate('tool')
                  } }
                ])
              }
            },
            h('span', { class: 't' }, clock(l.at)),
            h('span', { class: 'lv' }, l.stream === 'sys' ? '»' : LEVEL_TAG[l.level].trim()),
            h('span', { class: 'msg' }, l.text)
          )
        )
      : h('div', { class: 'empty' }, lines.length ? 'No lines match.' : source === BUILD_SOURCE ? 'Build output appears here.' : 'Start the project to see its output.')
  )
  return [bar, pinBar, body]
}

// -- Processes

function processesWindow(): Child[] {
  const runs = S.snap?.runs ?? []
  const sel = runs.find((r) => r.projectId === S.runSel)
  const bar = h(
    'div',
    { class: 'subbar' },
    tb('stop', 'Stop the selected run', () => sel && stop(sel.projectId), { disabled: !isLive(sel) }),
    tb('restart', 'Restart the selected run', () => sel && restart(sel.projectId), { disabled: !sel }),
    tb('output-pane', 'Show its output', () => sel && showOutput(sel.projectId), { disabled: !sel }),
    tb('clear', 'Clear finished runs', () => call('run.clearEnded', {}), { disabled: !runs.some((r) => !isLive(r)) }),
    sep(),
    tb('search', 'Find other .NET processes', scan, { label: S.scanning ? 'Scanning…' : 'Scan', disabled: S.scanning }),
    tb('kill', 'Kill the checked processes', killSelected, { label: S.orphanSel.size ? `Kill ${S.orphanSel.size}` : 'Kill', disabled: !S.orphanSel.size }),
    sep(),
    ic('plug'),
    h('input', {
      class: 'combo',
      style: { width: '64px' },
      placeholder: 'Port',
      value: S.port,
      dataset: { focus: 'port' },
      onInput: (e: Event) => (S.port = (e.target as HTMLInputElement).value.trim()),
      onKeydown: (e: KeyboardEvent) => e.key === 'Enter' && void freePort()
    }),
    tb(null, 'Stop whatever listens on this port', freePort, { label: 'Free port' })
  )

  const runTable = runs.length
    ? h(
        'table',
        { class: 'grid' },
        h('colgroup', null, h('col', { style: { width: '26px' } }), h('col'), h('col', { style: { width: '22%' } }), h('col', { style: { width: '20%' } }), h('col', { style: { width: '58px' } }), h('col', { style: { width: '22%' } })),
        h('thead', null, h('tr', null, h('th'), h('th', null, 'Project'), h('th', null, 'Worktree'), h('th', null, 'Status'), h('th', { class: 'num' }, 'PID'), h('th', null, 'URL'))),
        h(
          'tbody',
          null,
          runs.map((r) =>
            h(
              'tr',
              {
                class: S.runSel === r.projectId ? 'sel' : '',
                title: r.command,
                onClick: () => {
                  S.runSel = r.projectId
                  invalidate('tool')
                },
                onDblclick: () => showOutput(r.projectId),
                onContextmenu: (e: MouseEvent) => {
                  e.preventDefault()
                  S.runSel = r.projectId
                  openMenu(e.clientX, e.clientY, [
                    { label: 'Stop', icon: 'stop', disabled: !isLive(r), action: () => stop(r.projectId) },
                    { label: 'Restart', icon: 'restart', action: () => restart(r.projectId) },
                    { label: 'View Output', icon: 'output-pane', action: () => showOutput(r.projectId) },
                    ...(r.urls[0] ? [{ label: `Open ${r.urls[0]}`, icon: 'external', action: () => openUrl(r.urls[0]) }] : [])
                  ])
                }
              },
              h('td', { class: 'ic-cell' }, r.status === 'crashed' ? ic('error') : isLive(r) ? ic(r.status === 'running' ? 'play' : r.status === 'waiting' ? 'flame' : 'build') : ic('stop')),
              h('td', null, r.projectName, r.watch ? h('span', { class: 'muted' }, ' · watch') : null),
              h('td', { class: 'muted' }, baseName(r.root)),
              h('td', null, STATUS_LABEL[r.status], r.exitCode !== null && !isLive(r) ? h('span', { class: 'muted' }, ` (${r.exitCode})`) : null),
              h('td', { class: 'num muted' }, isLive(r) ? r.pid ?? '' : ''),
              h('td', { class: 'muted' }, r.urls[0] ?? '')
            )
          )
        )
      )
    : h('div', { class: 'empty' }, 'Projects you start appear here, from every worktree.')

  const orphanTable =
    S.orphans === null
      ? h('div', { class: 'empty' }, 'Scan to find dotnet processes Orca Dot Net did not start, such as a stuck dotnet.exe holding a port.')
      : S.orphans.length
        ? h(
            'table',
            { class: 'grid' },
            h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '62px' } }), h('col', { style: { width: '20%' } }), h('col', { style: { width: '84px' } }), h('col')),
            h('thead', null, h('tr', null, h('th'), h('th', { class: 'num' }, 'PID'), h('th', null, 'Name'), h('th', null, 'Kind'), h('th', null, 'Command line'))),
            h(
              'tbody',
              null,
              S.orphans.map((p) =>
                h(
                  'tr',
                  {
                    class: S.orphanSel.has(p.pid) ? 'sel' : '',
                    title: p.commandLine,
                    onClick: () => {
                      S.orphanSel.has(p.pid) ? S.orphanSel.delete(p.pid) : S.orphanSel.add(p.pid)
                      invalidate('tool')
                    }
                  },
                  h('td', { class: 'ic-cell' }, h('input', { type: 'checkbox', checked: S.orphanSel.has(p.pid), tabIndex: -1 })),
                  h('td', { class: 'num' }, p.pid),
                  h('td', null, p.name),
                  h('td', { class: 'muted' }, p.buildServer ? 'build server' : 'app'),
                  h('td', { class: 'muted mono' }, p.commandLine)
                )
              )
            )
          )
        : h('div', { class: 'empty' }, ic('check'), ' No stray .NET processes.')

  const section = (label: string) => h('div', { class: 'section' }, label, h('span', { class: 'rule' }))
  return [bar, h('div', { class: 'body', dataset: { scroll: 'processes' } }, section('Started by Orca Dot Net'), runTable, section('Other .NET processes'), orphanTable)]
}

// ------------------------------------------------------------------ status bar

function renderStatus(): Child[] {
  const build = activeBuild()
  const live = liveHere()
  const last = S.snap?.builds.find((b) => b.status !== 'running')
  const msg = S.message && S.message.until > Date.now() ? S.message : null
  let text: Child
  const job = S.snap?.job
  if (build) text = [h('span', null, `${ACTION_LABEL[build.action]} started: ${build.targetName}…`), h('span', { class: 'progress' })]
  else if (job) text = [h('span', null, `${job}…`), h('span', { class: 'progress' })]
  else if (msg) text = [ic(msg.icon), h('span', null, msg.text)]
  else if (S.loading) text = 'Loading solution…'
  else if (last && Date.now() - last.startedAt < 10 * 60_000)
    text = `${ACTION_LABEL[last.action]} ${last.status === 'succeeded' ? 'succeeded' : last.status} · ${last.targetName} · ${duration(last.durationMs)}`
  else text = 'Ready'
  const bar = regions.status
  bar.className = `statusbar ${build || job ? 'building' : live.length ? 'running' : ''}`
  return [
    h('div', { class: 'msg' }, text),
    h(
      'span',
      {
        class: 'item',
        title: 'Errors and warnings',
        onClick: () => {
          S.tool = 'errors'
          invalidate('tool')
        }
      },
      icon('error'),
      String(errorsCount()),
      icon('warning', 'warn'),
      String(warningsCount())
    ),
    live.length ? h('span', { class: 'item', title: live.map((r) => r.projectName).join(', ') }, ic('play'), `${live.length} running`) : null,
    h('span', { class: 'item', title: 'Configuration' }, `${prefs()?.configuration ?? 'Debug'}${prefs()?.runtime ? ` · ${prefs()!.runtime}` : ''}`)
  ]
}

// ------------------------------------------------------------------ context menu

function renderMenu(): Child[] {
  const m = S.menu
  if (!m) return []
  const el = h(
    'div',
    { class: 'menu', role: 'menu', onMousedown: (e: MouseEvent) => e.stopPropagation(), onContextmenu: (e: MouseEvent) => e.preventDefault() },
    m.items.map((item) => {
      if (item === 'sep') return h('div', { class: 'ms' })
      if ('header' in item) return h('div', { class: 'mh' }, item.header)
      return h(
        'div',
        {
          class: `mi ${item.disabled ? 'disabled' : ''}`,
          role: 'menuitem',
          'aria-disabled': item.disabled ? 'true' : null,
          onClick: () => {
            if (item.disabled) return
            closeMenu()
            void item.action?.()
          }
        },
        h('span', { class: 'gutter' }, item.checked ? ic('check') : item.icon ? (typeof item.icon === 'string' ? ic(item.icon) : item.icon()) : null),
        h('span', { class: 'text', style: item.bold ? { fontWeight: '700' } : undefined }, item.label),
        item.key ? h('span', { class: 'key' }, item.key) : null
      )
    })
  )
  // Keep it inside the frame.
  requestAnimationFrame(() => {
    const r = el.getBoundingClientRect()
    el.style.left = `${Math.max(2, Math.min(m.x, innerWidth - r.width - 4))}px`
    el.style.top = `${Math.max(2, m.y + r.height > innerHeight ? Math.max(2, m.y - r.height) : m.y)}px`
  })
  el.style.left = `${m.x}px`
  el.style.top = `${m.y}px`
  return [el]
}

// ------------------------------------------------------------------ mount

function installStyles(): void {
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(CSS)
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  } catch {
    document.head.appendChild(h('style', null, CSS))
  }
}

function onGlobalKey(e: KeyboardEvent): void {
  const ctrl = e.ctrlKey || e.metaKey
  if (e.key === 'Escape' && S.menu) return closeMenu()
  if (e.key === 'F5' && !ctrl && !e.shiftKey) {
    e.preventDefault()
    void startTarget()
  } else if (e.key === 'F5' && e.shiftKey && !ctrl) {
    e.preventDefault()
    void stopAll()
  } else if (e.key === 'F5' && e.shiftKey && ctrl) {
    e.preventDefault()
    void restartAll()
  } else if (ctrl && e.shiftKey && (e.key === 'B' || e.key === 'b')) {
    e.preventDefault()
    if (!activeBuild()) void build('build')
  } else if (ctrl && e.key === 'Pause') {
    e.preventDefault()
    void call('build.cancel', {})
  } else if (ctrl && e.key === ';') {
    e.preventDefault()
    regions.explorer.querySelector<HTMLInputElement>('input.search')?.focus()
  }
}

function setupSplitter(splitter: HTMLElement, top: HTMLElement, container: HTMLElement): void {
  const apply = () => (top.style.flex = `0 0 ${Math.round(S.split * 1000) / 10}%`)
  apply()
  splitter.addEventListener('pointerdown', (e) => {
    splitter.setPointerCapture(e.pointerId)
    splitter.classList.add('drag')
    const move = (ev: PointerEvent) => {
      const r = container.getBoundingClientRect()
      S.split = Math.min(0.85, Math.max(0.15, (ev.clientY - r.top) / r.height))
      apply()
    }
    const up = () => {
      splitter.classList.remove('drag')
      splitter.removeEventListener('pointermove', move)
      splitter.removeEventListener('pointerup', up)
      saveUi()
    }
    splitter.addEventListener('pointermove', move)
    splitter.addEventListener('pointerup', up)
  })
}

export function mount(root: HTMLElement): void {
  installStyles()
  loadUi()

  regions.toolbar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Standard' })
  regions.banner = h('div')
  regions.explorer = h('div', { class: 'pane top', 'aria-label': 'Solution Explorer' })
  regions.tool = h('div', { class: 'pane bottom' })
  regions.status = h('div', { class: 'statusbar', role: 'status' })
  regions.menu = h('div')
  renderers.toolbar = renderToolbar
  renderers.banner = renderBanner
  renderers.explorer = renderExplorer
  renderers.tool = renderTool
  renderers.status = renderStatus
  renderers.menu = renderMenu

  const splitter = h('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'horizontal', title: 'Drag to resize' })
  const panes = h('div', { class: 'panes' }, regions.explorer, splitter, regions.tool)
  const app = h('div', { id: 'app' }, regions.toolbar, regions.banner, panes, regions.status, regions.menu)
  root.replaceChildren(app)
  setupSplitter(splitter, regions.explorer, panes)

  document.addEventListener('mousedown', () => closeMenu())
  window.addEventListener('blur', () => closeMenu())
  window.addEventListener('resize', () => closeMenu())
  document.addEventListener('keydown', onGlobalKey)

  Object.assign(ctx, {
    call,
    tryCall,
    redraw: () => invalidate('tool', 'status'),
    flash,
    banner: showBanner,
    openMenu,
    openUrl,
    openFile,
    showOutput,
    saveAs: async (data: string | ArrayBuffer, suggestedName: string) => {
      const files = frame().files
      if (!files) {
        showBanner('Saving files needs the Orca desktop app.', 'warning')
        return false
      }
      try {
        const mimeType = suggestedName.endsWith('.sql') ? 'application/sql' : typeof data === 'string' ? 'text/plain' : suggestedName.endsWith('.json') ? 'application/json' : suggestedName.endsWith('.png') ? 'image/png' : 'application/octet-stream'
        const r = await files.saveAs({ data, suggestedName, mimeType })
        return r.status === 'saved'
      } catch (error) {
        showBanner(error instanceof Error ? error.message : String(error), 'warning')
        return false
      }
    },
    snap: () => S.snap,
    discovery,
    projects,
    projectById,
    runOf,
    prefs,
    setPrefs,
    replaceProject: (project: ProjectInfo) => {
      const d = S.snap?.discovery
      if (!S.snap || !d) return
      S.snap = { ...S.snap, discovery: { ...d, projects: d.projects.map((p) => (p.id === project.id ? project : p)) } }
      invalidate()
    },
    refresh,
    startProject: (p: ProjectInfo) => start(p)
  } satisfies typeof ctx)

  const b = bridge()
  b.on('dotnet.tests', (state: TestState) => setTestState(state))
  b.on('dotnet.nuget', (state: NugetState) => setNugetState(state))
  b.on('dotnet.ef', (state: EfState) => setEfState(state))
  b.on('dotnet.containers', (state: ContainersState) => setContainersState(state))
  b.on('dotnet.diag', (state: DiagState) => setDiagState(state))
  b.on('dotnet.publish', (state: PublishState) => setPublishState(state))
  b.on('dotnet.maui', (state: MauiState) => setMauiState(state))
  onMauiState(() => invalidate('toolbar'))
  b.on('dotnet.state', (state: DotnetState) => {
    if (!S.snap) return
    const before = activeBuild()
    S.snap = { ...S.snap, ...state }
    const after = activeBuild()
    if (before && !after) {
      const done = state.builds[0]
      if (done) {
        flash(
          `${ACTION_LABEL[done.action]} ${done.status}: ${done.errors} error${done.errors === 1 ? '' : 's'}, ${done.warnings} warning${done.warnings === 1 ? '' : 's'} (${duration(done.durationMs)})`,
          done.status === 'succeeded' ? 'check' : done.status === 'failed' ? 'error' : 'info',
          8000
        )
        if (done.status === 'failed' && done.errors) S.tool = 'errors'
      }
    }
    invalidate('toolbar', 'explorer', 'tool', 'status')
  })
  b.on('dotnet.logs', ({ batches }: { batches: { source: string; lines: LogLine[] }[] }) => {
    let visible = false
    for (const { source, lines } of batches) {
      const merged = [...(S.logs[source] ?? []), ...lines]
      S.logs[source] = merged.length > 3000 ? merged.slice(-3000) : merged
      if (source === S.outSource) visible = true
    }
    if (visible || S.tool !== 'output') invalidate('tool')
  })
  b.on('dotnet.pins', ({ pins }: { pins: PinnedEntry[] }) => {
    if (S.snap) S.snap = { ...S.snap, pins }
    invalidate('tool')
  })
  try {
    frame().on('workspace.changed', () => void refresh())
  } catch {
    // Older Orca: refresh by hand.
  }
  invalidate()
  void refresh()
}
