// 5. Endpoints: the URLs running apps listen on with quick links (Swagger, Scalar, OpenAPI,
// health, Aspire dashboard), and the workspace's .http requests with a response viewer.
import { shiftUrls } from '../../lib/ports'
import { LIVE_STATUSES, type HttpFile, type HttpResponse, type ProbeLink, type ProjectInfo, type RunInfo } from '../../protocol'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { baseName, duration } from '../format'
import { projectIcon } from '../icons'
import { empty, ic, pretty, section, select, sep, tb } from '../ui'

type Probe = { key: string; links: ProbeLink[] | null; loading: boolean }

const E = {
  probes: {} as Record<string, Probe>,
  files: null as HttpFile[] | null,
  loadingFiles: false,
  file: '',
  req: null as number | null,
  responses: {} as Record<string, HttpResponse>,
  sending: null as string | null,
  view: 'body' as 'body' | 'headers' | 'request'
}

const WEB_KINDS = new Set(['web', 'blazor', 'aspire'])
const live = (r: RunInfo | undefined) => !!r && LIVE_STATUSES.includes(r.status)
const fixUrl = (u: string) => u.replace(/:\/\/(\+|\*|0\.0\.0\.0|\[::\])(?=[:/]|$)/, '://localhost')

async function probe(project: ProjectInfo, run: RunInfo): Promise<void> {
  const key = `${run.startedAt}:${run.urls.join(',')}`
  E.probes[project.id] = { key, links: E.probes[project.id]?.links ?? null, loading: true }
  ctx.redraw()
  const r = await ctx.call<{ links: ProbeLink[] }>('endpoints.probe', { projectId: project.id }, 20000)
  E.probes[project.id] = { key, links: r?.links ?? [], loading: false }
  ctx.redraw()
}

async function loadFiles(): Promise<void> {
  E.loadingFiles = true
  ctx.redraw()
  const r = await ctx.call<{ files: HttpFile[] }>('http.files', {}, 30000)
  E.loadingFiles = false
  if (r) {
    E.files = r.files
    if (!r.files.some((f) => f.file === E.file)) {
      E.file = r.files[0]?.file ?? ''
      E.req = null
    }
  }
  ctx.redraw()
}

async function send(file: HttpFile, index: number): Promise<void> {
  const key = `${file.file}#${index}`
  E.sending = key
  E.req = index
  ctx.redraw()
  const env = ctx.prefs()?.httpEnv ?? ''
  const r = await ctx.call<HttpResponse>('http.send', { file: file.file, index, env: file.environments.includes(env) ? env : null }, 60000)
  E.sending = null
  if (r) E.responses[key] = r
  ctx.redraw()
}

function linkChip(link: ProbeLink): HTMLElement {
  const title = `${link.url}${link.status ? ` (HTTP ${link.status})` : ''}`
  return h(
    'button',
    {
      class: `link-chip ${link.ok ? '' : 'off'}`,
      title: link.ok ? title : `${link.label}: nothing at ${link.url}${link.status ? ` (HTTP ${link.status})` : ''}`,
      disabled: !link.ok,
      onClick: () => link.ok && void ctx.openUrl(link.url)
    },
    link.kind === 'dashboard' ? ic('gear') : link.kind === 'health' || link.kind === 'alive' ? ic(link.status && link.status < 300 ? 'pass' : 'warning') : null,
    link.label
  )
}

function appsSection(): Child[] {
  const projects = ctx.projects().filter((p) => WEB_KINDS.has(p.kind) || live(ctx.runOf(p.id)))
  if (!projects.length) return [empty('No web projects. Running apps and their URLs appear here.')]
  const rows = projects.map((p) => {
    const run = ctx.runOf(p.id)
    const running = live(run) && run!.status === 'running'
    // Stopped: the launch profile's URLs, moved by this worktree's port offset as a run would be.
    const profileUrl = shiftUrls(p.launchProfiles.find((x) => x.runnable)?.applicationUrl ?? '', ctx.snap()?.ports?.offset ?? 0)
    const urls = running && run!.urls.length ? run!.urls : profileUrl ? profileUrl.split(';') : []
    if (running && run!.urls.length) {
      const key = `${run!.startedAt}:${run!.urls.join(',')}`
      if (E.probes[p.id]?.key !== key) setTimeout(() => void probe(p, run!))
    }
    const pr = E.probes[p.id]
    return h(
      'tr',
      { class: running ? '' : 'dim' },
      h('td', { class: 'ic-cell' }, projectIcon(p)),
      h('td', null, p.name, h('div', { class: 'muted', style: { fontSize: '11px' } }, running ? 'Running' : live(run) ? 'Starting…' : 'Not running')),
      h(
        'td',
        { class: 'wrap' },
        urls.map((u) =>
          h(
            'div',
            null,
            running
              ? h('a', { href: '#', class: 'url', onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openUrl(fixUrl(u))) }, fixUrl(u))
              : h('span', { class: 'muted' }, u)
          )
        )
      ),
      h(
        'td',
        { class: 'wrap' },
        running
          ? pr?.loading && !pr.links
            ? h('span', { class: 'muted' }, 'Looking for Swagger, OpenAPI and health…')
            : h('div', { class: 'links' }, (pr?.links ?? []).filter((l) => l.kind !== 'app' && (l.ok || (l.kind !== 'health' && l.kind !== 'alive'))).map(linkChip))
          : null
      ),
      h(
        'td',
        { class: 'actions-cell' },
        running ? tb('refresh', 'Probe the links again', () => probe(p, run!)) : !live(run) && p.runnable ? tb('play', `Start ${p.name}`, () => ctx.startProject(p)) : null
      )
    )
  })
  return [
    h(
      'table',
      { class: 'grid' },
      h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '22%' } }), h('col', { style: { width: '30%' } }), h('col'), h('col', { style: { width: '30px' } })),
      h('thead', null, h('tr', null, h('th'), h('th', null, 'Project'), h('th', null, 'URLs'), h('th', null, 'Links'), h('th'))),
      h('tbody', null, rows)
    )
  ]
}

function responseView(file: HttpFile, index: number): Child {
  const key = `${file.file}#${index}`
  const r = E.responses[key]
  const req = file.requests[index]
  if (E.sending === key) return h('div', { class: 'details' }, h('div', { class: 'busy' }, h('span', { class: 'bar' }), `Sending ${req?.method} ${req?.url}…`))
  if (!r) return null
  const cls = `s${String(r.status)[0] ?? '0'}`
  const head = h(
    'div',
    { class: 'head' },
    r.error ? ic('error') : h('span', { class: `status-code ${cls}` }, String(r.status)),
    h('span', { class: 'name', title: `${r.method} ${r.url}` }, r.error ? r.error : `${r.statusText}  ·  ${r.method} ${r.url}`),
    !r.error ? h('span', { class: 'muted' }, `${duration(r.durationMs)} · ${r.size < 1024 ? `${r.size} B` : `${(r.size / 1024).toFixed(1)} KB`}${r.truncated ? ' (cut)' : ''}`) : null,
    sep(),
    ...(['body', 'headers', 'request'] as const).map((v) =>
      tb(null, `Show the ${v}`, () => ((E.view = v), ctx.redraw()), { label: v[0].toUpperCase() + v.slice(1), on: E.view === v, cls: 'filter-btn' })
    )
  )
  let content: Child
  if (E.view === 'headers') content = h('pre', { class: 'block' }, r.headers.map(([k, v]) => `${k}: ${v}`).join('\n') || '(no headers)')
  else if (E.view === 'request')
    content = h('pre', { class: 'block' }, [`${r.method} ${r.url}`, ...r.requestHeaders.map(([k, v]) => `${k}: ${v}`), '', r.requestBody].join('\n'))
  else content = h('pre', { class: `block ${r.error ? 'err' : ''}` }, r.error ? r.error : pretty(r.body) || '(empty body)')
  return h('div', { class: 'details' }, head, content)
}

function httpSection(): Child[] {
  if (E.files === null) {
    if (!E.loadingFiles) setTimeout(() => void loadFiles())
    return [empty('Looking for .http files…')]
  }
  if (!E.files.length) return [empty('No .http files in this workspace. Add one (Visual Studio’s templates include one) to send requests from here.')]
  const file = E.files.find((f) => f.file === E.file) ?? E.files[0]
  const env = ctx.prefs()?.httpEnv ?? ''
  const rows = file.requests.map((r) => {
    const key = `${file.file}#${r.index}`
    const res = E.responses[key]
    return h(
      'tr',
      {
        class: E.req === r.index ? 'sel' : '',
        title: `Line ${r.line}: ${r.method} ${r.url}`,
        onClick: () => ((E.req = r.index), ctx.redraw()),
        onDblclick: () => void send(file, r.index)
      },
      h('td', null, h('span', { class: `method ${r.method}` }, r.method)),
      h('td', null, r.name ? h('span', null, h('b', null, r.name), ' ') : null, h('span', { class: r.name ? 'muted' : '' }, r.url)),
      h('td', { class: 'num' }, res ? (res.error ? ic('error') : h('span', { class: `status-code s${String(res.status)[0]}` }, String(res.status))) : ''),
      h(
        'td',
        { class: 'actions-cell' },
        tb(E.sending === key ? 'running' : 'send2', `Send ${r.method} ${r.url}`, () => send(file, r.index), { disabled: !!E.sending })
      )
    )
  })
  return [
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'File:'),
      select({
        value: file.file,
        options: E.files.map((f) => ({ value: f.file, label: f.relPath })),
        onChange: (v) => {
          E.file = v
          E.req = null
          ctx.redraw()
        },
        width: '50%'
      }),
      file.environments.length
        ? [
            h('span', { class: 'label' }, 'Environment:'),
            select({
              value: file.environments.includes(env) ? env : '',
              options: [{ value: '', label: '(none)' }, ...file.environments.map((e) => ({ value: e, label: e }))],
              onChange: (v) => ctx.setPrefs({ httpEnv: v })
            })
          ]
        : null,
      tb('go-to', 'Open the .http file', () => ctx.openFile(file.file)),
      tb('refresh', 'Reload .http files', loadFiles)
    ),
    file.requests.length
      ? h(
          'table',
          { class: 'grid' },
          h('colgroup', null, h('col', { style: { width: '62px' } }), h('col'), h('col', { style: { width: '44px' } }), h('col', { style: { width: '30px' } })),
          h('tbody', null, rows)
        )
      : empty(`${baseName(file.file)} has no requests.`)
  ]
}

export const endpointsTool: ToolModule = {
  id: 'endpoints',
  label: 'Endpoints',
  title: 'Endpoints',
  icon: 'globe',
  badge() {
    const n = (ctx.snap()?.runs ?? []).filter((r) => r.status === 'running' && r.urls.length).length
    return n ? { count: n, tone: 'green' } : null
  },
  onShow() {
    if (E.files === null && !E.loadingFiles) void loadFiles()
  },
  onRoot() {
    E.files = null
    E.file = ''
    E.req = null
    E.responses = {}
    E.probes = {}
  },
  render() {
    const file = E.files?.find((f) => f.file === E.file) ?? E.files?.[0]
    const body = h(
      'div',
      { class: 'body', dataset: { scroll: 'endpoints' } },
      section('Running apps'),
      appsSection(),
      section('.http requests', E.loadingFiles ? h('span', { class: 'muted' }, 'Loading…') : null),
      httpSection()
    )
    return [h('div', { class: 'split' }, body, file && E.req !== null ? responseView(file, E.req) : null)]
  }
}
