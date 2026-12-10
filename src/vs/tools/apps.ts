// Running Apps: every .NET process on the machine with the TCP ports it listens on, which workspace
// project it belongs to, and a Stop for any of them (or for every instance of a project).
import type { DotnetApp, DotnetAppKind } from '../../protocol'
import { ctx, type MenuItem, type ToolModule } from '../ctx'
import { h } from '../dom'
import { baseName } from '../format'
import { checkbox, empty, field, ic, relTime, sep, tb } from '../ui'

const F = {
  apps: null as DotnetApp[] | null,
  loading: false,
  error: null as string | null,
  sel: null as number | null,
  search: '',
  workspaceOnly: false,
  showTooling: false,
  stopping: new Set<number>(),
  loadedAt: 0
}

const KIND_LABEL: Record<DotnetAppKind, string> = { app: 'App', launcher: 'Launcher', sdk: 'SDK command', 'build-server': 'Build server' }
const KIND_TITLE: Record<DotnetAppKind, string> = {
  app: 'A running .NET app',
  launcher: 'dotnet run or dotnet watch: it starts the app below it; stopping it stops the app too',
  sdk: 'A .NET SDK command (build, test, restore…): it ends on its own',
  'build-server': 'An MSBuild, compiler or Razor build server: it lingers to speed up builds'
}

async function load(): Promise<void> {
  F.loading = true
  F.error = null
  ctx.redraw()
  const r = await ctx.tryCall<{ apps: DotnetApp[] }>('apps.list', {}, 90000)
  F.loading = false
  if (r.ok) {
    F.apps = r.value.apps
    F.loadedAt = Date.now()
    if (F.sel !== null && !F.apps.some((a) => a.pid === F.sel)) F.sel = null
  } else F.error = r.error
  ctx.redraw()
}

const sameRoot = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()

/** Stops one process: a run Orca Dot Net owns the normal way, anything else with its tree. */
async function stopApp(a: DotnetApp): Promise<void> {
  F.stopping.add(a.pid)
  ctx.redraw()
  const run = a.runProjectId ? ctx.runOf(a.runProjectId) : undefined
  if (a.runProjectId && run) {
    await ctx.call('run.stop', { projectId: a.runProjectId }, 45000)
    ctx.flash(`Stopped ${run.projectName}.`, 'stop')
  } else {
    const r = await ctx.call<{ ok: boolean; message: string }>('proc.kill', { pid: a.pid }, 30000)
    if (r) ctx.flash(r.ok ? `Stopped ${a.name} (pid ${a.pid}).` : r.message, r.ok ? 'kill' : 'warning')
  }
  F.stopping.delete(a.pid)
  await load()
}

/** Stops every instance of a project, wherever it was started. */
export async function stopProjectInstances(projectIds: string[] | undefined): Promise<void> {
  const r = await ctx.call<{ stopped: number; message: string }>('apps.stopInstances', projectIds ? { projectIds } : {}, 120000)
  if (r) ctx.flash(r.message, r.stopped ? 'stop' : 'info', 6000)
  if (F.apps !== null) await load()
}

/** Puts the window in front and lists the apps again (after a Stop All elsewhere in the panel). */
export function reloadApps(): void {
  if (F.apps !== null && !F.loading) void load()
}

function visible(): DotnetApp[] {
  const root = ctx.discovery()?.root
  const q = F.search.trim().toLowerCase()
  return (F.apps ?? []).filter((a) => {
    if (!F.showTooling && (a.kind === 'sdk' || a.kind === 'build-server')) return false
    if (F.workspaceOnly && !(root && a.root && sameRoot(a.root, root))) return false
    if (!q) return true
    return [a.name, a.projectName ?? '', String(a.pid), a.commandLine, ...a.ports.map(String)].some((s) => s.toLowerCase().includes(q))
  })
}

function urlsFor(a: DotnetApp, port: number): string[] {
  const run = a.runProjectId ? ctx.runOf(a.runProjectId) : undefined
  const known = (run?.urls ?? []).filter((u) => new RegExp(`:${port}(/|$)`).test(u)).map((u) => u.replace(/:\/\/(\+|\*|0\.0\.0\.0|\[::\])/, '://localhost'))
  return known.length ? known : [`http://localhost:${port}`, `https://localhost:${port}`]
}

function menuFor(a: DotnetApp): MenuItem[] {
  const items: MenuItem[] = [{ label: a.runProjectId ? 'Stop' : `Stop Process ${a.pid}`, icon: 'stop', disabled: F.stopping.has(a.pid), action: () => stopApp(a) }]
  if (a.projectId) items.push({ label: `Stop All Instances of ${a.projectName}`, icon: 'kill', action: () => stopProjectInstances([a.projectId!]) })
  if (a.runProjectId) items.push({ label: 'View Output', icon: 'output-pane', action: () => ctx.showOutput(a.runProjectId!) })
  if (a.ports.length) {
    items.push('sep')
    for (const port of a.ports) for (const url of urlsFor(a, port)) items.push({ label: `Open ${url}`, icon: 'external', action: () => ctx.openUrl(url) })
  }
  return items
}

function mb(bytes: number | null): string {
  return bytes === null ? '' : `${Math.round(bytes / (1024 * 1024))} MB`
}

function row(a: DotnetApp): HTMLTableRowElement {
  const stopping = F.stopping.has(a.pid)
  const root = ctx.discovery()?.root
  const here = !!(root && a.root && sameRoot(a.root, root))
  return h(
    'tr',
    {
      class: `${F.sel === a.pid ? 'sel' : ''} ${a.kind === 'app' ? '' : 'dim'}`,
      title: a.commandLine || a.exe,
      onClick: () => {
        F.sel = a.pid
        ctx.redraw()
      },
      onDblclick: () => a.runProjectId && ctx.showOutput(a.runProjectId),
      onContextmenu: (e: MouseEvent) => {
        e.preventDefault()
        F.sel = a.pid
        ctx.openMenu(e.clientX, e.clientY, menuFor(a))
      }
    },
    h('td', { class: 'ic-cell', title: KIND_TITLE[a.kind] }, ic(a.kind === 'app' ? (a.ports.length ? 'globe' : 'process') : a.kind === 'launcher' ? 'play-outline' : 'build')),
    h('td', null, a.name, a.kind === 'app' ? null : h('span', { class: 'muted' }, ` · ${KIND_LABEL[a.kind]}`)),
    h('td', { class: 'num' }, a.pid),
    h(
      'td',
      null,
      a.projectName
        ? [h('span', { title: a.projectId ?? '' }, a.projectName), here ? null : h('span', { class: 'muted', title: a.root ?? '' }, ` · ${baseName(a.root ?? '')}`)]
        : h('span', { class: 'muted' }, '')
    ),
    h(
      'td',
      null,
      a.ports.length
        ? a.ports.map((port) =>
            h(
              'a',
              {
                href: '#',
                class: 'tag blue',
                title: `Open ${urlsFor(a, port)[0]}`,
                onClick: (e: MouseEvent) => {
                  e.preventDefault()
                  e.stopPropagation()
                  void ctx.openUrl(urlsFor(a, port)[0])
                }
              },
              String(port)
            )
          )
        : h('span', { class: 'muted' }, '—')
    ),
    h('td', { class: 'muted' }, a.runProjectId ? 'Orca Dot Net' : 'Elsewhere'),
    h('td', { class: 'num muted' }, mb(a.memory)),
    h('td', { class: 'muted', title: a.startedAt ? new Date(a.startedAt).toLocaleString() : '' }, a.startedAt ? relTime(a.startedAt) : ''),
    h(
      'td',
      null,
      tb('stop', a.runProjectId ? `Stop ${a.projectName ?? a.name}` : `Stop process ${a.pid} and the processes it started`, () => stopApp(a), {
        label: stopping ? 'Stopping…' : 'Stop',
        disabled: stopping
      })
    )
  )
}

export const appsTool: ToolModule = {
  id: 'apps',
  label: 'Running Apps',
  title: 'Running .NET Apps and Ports',
  icon: 'plug',
  badge() {
    if (!F.apps) return null
    const n = F.apps.filter((a) => a.kind === 'app').length
    return n ? { count: n, tone: 'blue' } : null
  },
  onShow() {
    if (!F.loading) void load()
  },
  onRoot() {
    F.sel = null
  },
  render() {
    const list = visible()
    const sel = F.apps?.find((a) => a.pid === F.sel)
    const root = ctx.discovery()?.root
    const bar = h(
      'div',
      { class: 'subbar' },
      tb('refresh', 'List the running .NET apps and their ports again', load, { label: F.loading ? 'Scanning…' : 'Refresh', disabled: F.loading }),
      sep(),
      tb('stop', sel ? `Stop ${sel.name} (pid ${sel.pid})` : 'Stop the selected app', () => sel && stopApp(sel), { disabled: !sel || F.stopping.has(sel.pid) }),
      tb('kill', sel?.projectName ? `Stop every instance of ${sel.projectName}` : 'Stop every instance of the selected app\'s project', () => sel?.projectId && stopProjectInstances([sel.projectId]), {
        disabled: !sel?.projectId
      }),
      sep(),
      field({ value: F.search, set: (v) => (F.search = v), placeholder: 'Filter by name, pid or port', focus: 'apps-search', cls: 'search', width: '200px', redraw: true }),
      checkbox('This workspace only', F.workspaceOnly, (v) => ((F.workspaceOnly = v), ctx.redraw()), root ? `Only apps of projects in ${baseName(root)}` : ''),
      checkbox('SDK commands and build servers', F.showTooling, (v) => ((F.showTooling = v), ctx.redraw()), 'Also list dotnet build, test and restore commands and the MSBuild, compiler and Razor build servers'),
      F.loadedAt ? h('span', { class: 'note' }, `Updated ${relTime(F.loadedAt)}`) : null
    )
    if (F.error) return [bar, h('div', { class: 'note err' }, F.error)]
    if (F.apps === null) return [bar, empty(F.loading ? 'Looking for running .NET apps…' : 'Refresh to list the running .NET apps.')]
    const hidden = F.apps.length - list.length
    return [
      bar,
      h(
        'div',
        { class: 'body', dataset: { scroll: 'apps' } },
        list.length
          ? h(
              'table',
              { class: 'grid' },
              h(
                'colgroup',
                null,
                h('col', { style: { width: '26px' } }),
                h('col', { style: { width: '22%' } }),
                h('col', { style: { width: '62px' } }),
                h('col', { style: { width: '20%' } }),
                h('col'),
                h('col', { style: { width: '92px' } }),
                h('col', { style: { width: '70px' } }),
                h('col', { style: { width: '84px' } }),
                h('col', { style: { width: '84px' } })
              ),
              h(
                'thead',
                null,
                h('tr', null, h('th'), h('th', null, 'Process'), h('th', { class: 'num' }, 'PID'), h('th', null, 'Project'), h('th', null, 'Ports'), h('th', null, 'Started by'), h('th', { class: 'num' }, 'Memory'), h('th', null, 'Started'), h('th'))
              ),
              h('tbody', null, list.map(row))
            )
          : empty(ic('check'), F.apps.length ? ' Nothing matches the filter.' : ' No .NET apps are running.'),
        hidden > 0 && list.length ? h('div', { class: 'note' }, `${hidden} more hidden by the filters.`) : null
      )
    ]
  }
}
