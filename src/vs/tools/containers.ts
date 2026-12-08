// 11. Containers and Aspire: each AppHost's resources and dashboard, compose files (up, down…),
// Dockerfiles and SDK container builds, and the containers Docker runs (start, stop, logs).
import type { AspireHost, AspireResource, ComposeAction, ContainerInfo, ContainersState } from '../../protocol'
import { DOCKER_SOURCE, LIVE_STATUSES } from '../../protocol'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { checkbox, confirmTb, empty, field, ic, section, tb } from '../ui'

const F = {
  state: null as ContainersState | null,
  loading: false,
  showAll: false,
  tags: {} as Record<string, string>,
  sel: null as string | null
}

export function setContainersState(state: ContainersState): void {
  const root = ctx.discovery()?.root
  if (root && state.root && root.toLowerCase() !== state.root.toLowerCase()) return
  F.state = state
  ctx.redraw()
}

async function load(force = false): Promise<void> {
  F.loading = true
  ctx.redraw()
  const s = await ctx.call<ContainersState>('containers.get', { force }, 60000)
  F.loading = false
  if (s) setContainersState(s)
  else ctx.redraw()
}

async function act(name: string, input: Record<string, unknown>, done?: string): Promise<void> {
  const r = await ctx.tryCall<ContainersState>(name, input, 1800000)
  if (r.ok) {
    setContainersState(r.value)
    if (done && !r.value.error) ctx.flash(done, 'check')
  } else if (F.state) {
    F.state = { ...F.state, error: r.error, busy: null }
    ctx.redraw()
  } else ctx.banner(r.error)
}

const repoOf = (image: string) => image.replace(/@.*$/, '').replace(/:[^/:]*$/, '').toLowerCase()

/** Containers that belong to this workspace: its compose files, image tags or Aspire resources. */
function related(c: ContainerInfo, s: ContainersState): boolean {
  const files = s.composeFiles.map((f) => f.file.toLowerCase())
  if (c.composeFiles.some((f) => files.includes(f.toLowerCase()))) return true
  if (c.composeProject && s.composeFiles.some((f) => f.project === c.composeProject)) return true
  if (s.dockerfiles.some((d) => repoOf(F.tags[d.file] ?? d.tag) === repoOf(c.image))) return true
  return s.aspire.some((a) => a.resources.some((r) => r.kind === 'container' && c.name.startsWith(`${r.name}-`)))
}

const stateTone = (state: string) => (state === 'running' ? 'green' : state === 'exited' || state === 'dead' ? 'red' : state === 'paused' || state === 'restarting' ? 'yellow' : '')

function hostPort(c: ContainerInfo): number | null {
  const m = /:(\d+)->/.exec(c.ports)
  return m ? Number(m[1]) : null
}

function containerRow(c: ContainerInfo, busy: boolean): HTMLElement {
  const running = c.state === 'running'
  const port = hostPort(c)
  return h(
    'tr',
    {
      class: F.sel === c.id ? 'sel' : '',
      title: `${c.image}\n${c.status}${c.composeProject ? `\ncompose: ${c.composeProject}/${c.composeService}` : ''}`,
      onClick: () => ((F.sel = c.id), ctx.redraw()),
      onDblclick: () => void logs(c)
    },
    h('td', { class: 'ic-cell' }, ic('container')),
    h('td', null, c.name),
    h('td', { class: 'muted' }, c.image),
    h('td', null, h('span', { class: `tag ${stateTone(c.state)}` }, c.state)),
    h(
      'td',
      { class: 'muted' },
      port
        ? h('a', { href: '#', onClick: (e: MouseEvent) => (e.preventDefault(), e.stopPropagation(), void ctx.openUrl(`http://localhost:${port}`)) }, c.ports.split(',')[0])
        : c.ports.split(',')[0]
    ),
    h(
      'td',
      { class: 'actions-cell' },
      h(
        'span',
        { class: 'row-actions' },
        running
          ? tb('stop', 'Stop', () => act('docker.container', { id: c.id, action: 'stop' }), { disabled: busy })
          : tb('play', 'Start', () => act('docker.container', { id: c.id, action: 'start' }), { disabled: busy }),
        tb('restart', 'Restart', () => act('docker.container', { id: c.id, action: 'restart' }), { disabled: busy || !running }),
        tb('output-pane', 'docker logs (last 500 lines)', () => logs(c)),
        confirmTb(`rm-${c.id}`, 'trash', `Remove ${c.name} (docker rm -f)`, '', () => act('docker.container', { id: c.id, action: 'remove' }, `${c.name} removed.`), { disabled: busy })
      )
    )
  )
}

async function logs(c: ContainerInfo): Promise<void> {
  const r = await ctx.call<{ source: string }>('docker.logs', { id: c.id, name: c.name, tail: 500 }, 60000)
  if (r) ctx.showOutput(r.source)
}

function resourceStatus(r: AspireResource, host: AspireHost, s: ContainersState): Child {
  const run = ctx.runOf(host.projectId)
  const up = !!run && LIVE_STATUSES.includes(run.status)
  if (r.kind === 'container') {
    const c = s.containers.find((x) => x.name.startsWith(`${r.name}-`))
    return c ? h('span', { class: `tag ${stateTone(c.state)}`, title: c.status }, c.state) : h('span', { class: 'muted' }, up ? 'starting…' : '—')
  }
  if (r.kind === 'project') {
    const p = ctx.projects().find((x) => x.name === r.projectName)
    return h('span', { class: 'muted', title: p?.relPath ?? '' }, up ? 'run by the AppHost' : p ? 'project' : 'project (not found)')
  }
  return h('span', { class: 'muted' }, r.kind === 'database' ? `in ${r.parent ?? '?'}` : '')
}

const KIND_ICON: Record<string, string> = { project: 'framework', container: 'container', database: 'database', executable: 'terminal', parameter: 'key', connectionString: 'plug', other: 'dependencies' }

function aspireSection(s: ContainersState): Child[] {
  return s.aspire.map((a) => {
    const run = ctx.runOf(a.projectId)
    const live = !!run && LIVE_STATUSES.includes(run.status)
    const project = ctx.projectById(a.projectId)
    return h(
      'div',
      null,
      h(
        'div',
        { class: 'form-row' },
        ic('aspire2'),
        h('b', null, a.name),
        live ? h('span', { class: 'tag green' }, run!.status) : h('span', { class: 'tag' }, 'stopped'),
        live
          ? tb('stop', 'Stop the AppHost', () => ctx.call('run.stop', { projectId: a.projectId }), { label: 'Stop' })
          : tb('play', 'Run the AppHost', () => project && ctx.startProject(project), { label: 'Run', disabled: !project }),
        run?.dashboardUrl ? tb('globe', 'Open the Aspire dashboard (signed in)', () => ctx.openUrl(run.dashboardUrl!), { label: 'Dashboard' }) : null,
        a.file ? tb('go-to', 'Open the AppHost code', () => ctx.openFile(a.file!), { label: a.file.split(/[\\/]/).pop() }) : null
      ),
      a.resources.length
        ? h(
            'table',
            { class: 'grid' },
            h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '130px' } }), h('col', { style: { width: '110px' } }), h('col'), h('col', { style: { width: '120px' } })),
            h('thead', null, h('tr', null, h('th'), h('th', null, 'Resource'), h('th', null, 'Type'), h('th', null, 'References'), h('th', null, 'Status'))),
            h(
              'tbody',
              null,
              a.resources.map((r) =>
                h(
                  'tr',
                  { title: `${a.file ?? ''}:${r.line}` },
                  h('td', { class: 'ic-cell' }, ic(KIND_ICON[r.kind] ?? 'dependencies')),
                  h('td', null, r.name),
                  h('td', { class: 'muted' }, r.projectName ?? r.type),
                  h('td', { class: 'muted' }, r.references.join(', ')),
                  h('td', null, resourceStatus(r, a, s))
                )
              )
            )
          )
        : h('div', { class: 'note' }, 'No resources found in the AppHost code (resources added in loops or helper methods are not read).')
    )
  })
}

export const containersTool: ToolModule = {
  id: 'containers',
  label: 'Containers',
  title: 'Containers and Aspire',
  icon: 'container',
  badge() {
    const s = F.state
    if (!s) return null
    const n = s.containers.filter((c) => c.state === 'running' && related(c, s)).length
    return n ? { count: n, tone: 'blue' } : null
  },
  onShow() {
    if (!F.loading) void load()
  },
  onRoot() {
    F.state = null
    F.tags = {}
  },
  render() {
    const s = F.state
    const bar = h(
      'div',
      { class: 'subbar' },
      tb('refresh', 'Look for Dockerfiles, compose files and containers again', () => load(true), { disabled: F.loading }),
      checkbox('All containers', F.showAll, (v) => ((F.showAll = v), ctx.redraw()), 'Show every container, not only those of this workspace'),
      tb('output-pane', 'Show the Docker output', () => ctx.showOutput(DOCKER_SOURCE)),
      s?.docker
        ? h('span', { class: 'note' }, s.docker.version ? `Docker ${s.docker.version}` : '')
        : null
    )
    if (!s) return [bar, empty(F.loading ? 'Looking for containers…' : '')]
    const busy = !!s.busy
    const projects = ctx.projects()
    const withDockerfile = new Set(s.dockerfiles.map((d) => d.projectId).filter(Boolean))
    const sdkCandidates = projects.filter((p) => ['web', 'worker', 'console', 'blazor'].includes(p.kind) && !withDockerfile.has(p.id))
    const containers = s.containers.filter((c) => F.showAll || related(c, s))

    const composeRows = s.composeFiles.map((f) => {
      const up = s.containers.filter((c) => c.state === 'running' && (c.composeFiles.some((x) => x.toLowerCase() === f.file.toLowerCase()) || c.composeProject === f.project)).length
      const btn = (a: ComposeAction, iconName: string, label: string) =>
        tb(iconName, `docker compose ${a}`, () => act('docker.compose', { file: f.file, action: a }, `compose ${a} done.`), { label, disabled: busy || !s.docker?.version })
      return h(
        'div',
        { class: 'form-row' },
        ic('container'),
        h('a', { href: '#', onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openFile(f.file)) }, f.relPath),
        h('span', { class: 'muted' }, `${f.project} · ${f.services.length} service${f.services.length === 1 ? '' : 's'}${f.services.length ? ` (${f.services.join(', ')})` : ''}`),
        h('span', { class: `tag ${up ? 'green' : ''}` }, `${up} running`),
        btn('up', 'play', 'Up'),
        btn('down', 'stop', 'Down'),
        btn('restart', 'restart', 'Restart'),
        btn('build', 'build', 'Build'),
        btn('pull', 'restore', 'Pull')
      )
    })

    const dockerfileRows = s.dockerfiles.map((d) =>
      h(
        'div',
        { class: 'form-row' },
        ic('container'),
        h('a', { href: '#', title: d.file, onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openFile(d.file)) }, d.relPath),
        h('span', { class: 'muted', title: d.context }, `context ${d.contextRel}`),
        field({ value: F.tags[d.file] ?? d.tag, set: (v) => (F.tags[d.file] = v), focus: `tag-${d.file}`, width: '150px', placeholder: d.tag }),
        tb('build', `docker build -f ${d.relPath}`, () => act('docker.build', { dockerfile: d.file, tag: F.tags[d.file] ?? d.tag }, 'Image built.'), { label: 'Build image', disabled: busy || !s.docker?.version })
      )
    )

    const sdkRows = sdkCandidates.map((p) =>
      h(
        'div',
        { class: 'form-row' },
        ic('framework'),
        h('span', null, p.name),
        h('span', { class: 'muted' }, 'no Dockerfile: the .NET SDK can build the image'),
        tb('container', 'dotnet publish /t:PublishContainer (needs a running Docker)', () => act('docker.publish', { projectId: p.id }, `${p.name} image published.`), { label: 'Publish container', disabled: busy || !!ctx.snap()?.job })
      )
    )

    return [
      bar,
      s.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), s.busy) : null,
      s.error ? h('div', { class: 'note err' }, s.error) : null,
      s.docker?.error ? h('div', { class: 'note warn' }, ic('warning'), ' ', s.docker.error) : null,
      h(
        'div',
        { class: 'body', dataset: { scroll: 'containers' } },
        s.aspire.length ? [section('Aspire'), ...aspireSection(s)] : null,
        s.composeFiles.length ? [section('Compose files'), ...composeRows] : null,
        section('Images'),
        dockerfileRows.length ? dockerfileRows : h('div', { class: 'note' }, 'No Dockerfile in this workspace.'),
        sdkRows,
        section(`Containers${F.showAll ? '' : ' of this workspace'}`),
        !s.docker?.version
          ? h('div', { class: 'note' }, 'Docker is not available.')
          : containers.length
            ? h(
                'table',
                { class: 'grid' },
                h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '170px' } }), h('col'), h('col', { style: { width: '70px' } }), h('col', { style: { width: '150px' } }), h('col', { style: { width: '100px' } })),
                h('thead', null, h('tr', null, h('th'), h('th', null, 'Name'), h('th', null, 'Image'), h('th', null, 'State'), h('th', null, 'Ports'), h('th'))),
                h('tbody', null, containers.map((c) => containerRow(c, busy)))
              )
            : h('div', { class: 'note' }, F.showAll ? 'No containers.' : 'None of this workspace. Tick "All containers" to see the rest.')
      )
    ]
  }
}
