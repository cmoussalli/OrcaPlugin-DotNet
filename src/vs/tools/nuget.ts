// 7. NuGet Package Manager: installed packages across projects (with versions that differ),
// updates (dotnet list package --outdated), vulnerabilities (--vulnerable), and nuget.org search;
// install, update and remove for chosen projects. Central Package Management is shown and used.
// Sources: the package sources of the NuGet.Config files (add, edit, enable, disable, remove);
// Browse searches one of them or every enabled one.
import type { NugetConfigScope, NugetConfigTarget, NugetSearchResult, NugetSource, NugetState, PackageRef, ProjectInfo } from '../../protocol'
import { NUGET_SOURCE } from '../../protocol'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { checkbox, confirmTb, empty, field, ic, relTime, select, sep, tb } from '../ui'

type Mode = 'installed' | 'updates' | 'vulnerable' | 'browse' | 'sources'

type SourceForm = { name: string; url: string; target: 'workspace' | 'user'; username: string; password: string; clearTextOk: boolean; editing: string | null }
const blankForm = (): SourceForm => ({ name: '', url: '', target: 'workspace', username: '', password: '', clearTextOk: false, editing: null })

const N = {
  state: null as NugetState | null,
  loading: false,
  mode: 'installed' as Mode,
  project: '',
  filter: '',
  sel: null as string | null,
  query: '',
  prerelease: false,
  /** The source Browse searches; '' for every enabled one. */
  source: '',
  results: null as NugetSearchResult[] | null,
  searchErrors: [] as string[],
  searching: false,
  versions: {} as Record<string, string[] | 'loading'>,
  versionErrors: {} as Record<string, string[]>,
  version: '',
  targets: new Set<string>(),
  form: blankForm(),
  saving: false
}

export function setNugetState(state: NugetState): void {
  const root = ctx.discovery()?.root
  if (root && state.root && root.toLowerCase() !== state.root.toLowerCase()) return
  N.state = state
  ctx.redraw()
}

async function load(): Promise<void> {
  N.loading = true
  const s = await ctx.call<NugetState>('nuget.get', {})
  N.loading = false
  if (!s) return
  setNugetState(s)
  if (!s.sources) void reloadSources()
  if (!s.listedAt && !s.busy) void refresh({})
}

async function reloadSources(): Promise<void> {
  const s = await ctx.call<NugetState>('nuget.sources', {})
  if (s) sourcesChanged(s)
}

/** New sources: forget versions read from the old ones, and a Browse pick that is gone. */
function sourcesChanged(s: NugetState): void {
  N.versions = {}
  N.versionErrors = {}
  if (N.source && !s.sources?.sources.some((x) => x.name === N.source)) N.source = ''
  setNugetState(s)
}

async function saveSource(): Promise<void> {
  const f = N.form
  const name = f.name.trim()
  const known = N.state?.sources?.sources.find((s) => s.name.toLowerCase() === name.toLowerCase())
  // An empty password keeps the stored credentials; a new user name needs one.
  if (f.username.trim() && !f.password && f.username.trim() !== (known?.username ?? '')) return ctx.banner('Enter the password (or personal access token) for that user name.', 'warning')
  N.saving = true
  ctx.redraw()
  const s = await ctx.call<NugetState>(
    'nuget.saveSource',
    // Orca rejects request fields that are undefined: leave them out instead.
    {
      name,
      url: f.url.trim(),
      target: f.target,
      ...(f.password ? { username: f.username.trim(), password: f.password } : {}),
      ...(f.password && f.target === 'workspace' && f.clearTextOk ? { allowClearTextInWorkspace: true } : {})
    },
    120000
  )
  N.saving = false
  if (!s) return ctx.redraw()
  N.form = blankForm()
  sourcesChanged(s)
  ctx.flash(`Package source ${name} saved.`, 'check')
}

async function removeSource(name: string): Promise<void> {
  const s = await ctx.call<NugetState>('nuget.removeSource', { name }, 60000)
  if (!s) return
  if (N.form.editing === name) N.form = blankForm()
  sourcesChanged(s)
  ctx.flash(`Package source ${name} removed.`, 'trash')
}

async function enableSource(name: string, enabled: boolean): Promise<void> {
  const s = await ctx.call<NugetState>('nuget.enableSource', { name, enabled }, 60000)
  if (s) sourcesChanged(s)
  else ctx.redraw()
}

function editSource(s: NugetSource): void {
  N.form = { name: s.name, url: s.url, target: s.scope === 'user' ? 'user' : 'workspace', username: s.username ?? '', password: '', clearTextOk: false, editing: s.name }
  ctx.redraw()
}

async function refresh(options: { outdated?: boolean; vulnerable?: boolean }): Promise<void> {
  const s = await ctx.call<NugetState>('nuget.refresh', options, 600000)
  if (s) setNugetState(s)
}

async function search(): Promise<void> {
  N.searching = true
  ctx.redraw()
  const r = await ctx.call<{ results: NugetSearchResult[]; errors: string[] }>('nuget.search', { query: N.query, prerelease: N.prerelease, ...(N.source ? { source: N.source } : {}) }, 60000)
  N.searching = false
  N.results = r?.results ?? []
  N.searchErrors = r?.errors ?? []
  ctx.redraw()
}

async function loadVersions(id: string): Promise<void> {
  const key = `${id.toLowerCase()}|${N.prerelease}`
  if (N.versions[key]) return
  N.versions[key] = 'loading'
  const r = await ctx.call<{ versions: string[]; errors: string[] }>('nuget.versions', { id, prerelease: N.prerelease }, 60000)
  N.versions[key] = r?.versions ?? []
  N.versionErrors[key] = r?.errors ?? []
  if (N.sel?.toLowerCase() === id.toLowerCase() && !N.version) N.version = r?.versions[0] ?? ''
  ctx.redraw()
}

async function install(id: string, version: string, projectIds: string[]): Promise<void> {
  if (!version) return ctx.banner('Pick a version first.', 'warning')
  if (!projectIds.length) return ctx.banner('Tick the projects to install it into.', 'warning')
  ctx.flash(`Installing ${id} ${version}…`, 'package')
  const s = await ctx.call<NugetState>('nuget.install', { projectIds, id, version }, 600000)
  if (s) {
    setNugetState(s)
    ctx.flash(`${id} ${version} installed in ${projectIds.length} project${projectIds.length === 1 ? '' : 's'}.`, 'check')
  }
}

async function remove(id: string, projectIds: string[]): Promise<void> {
  const s = await ctx.call<NugetState>('nuget.remove', { projectIds, id }, 600000)
  if (s) {
    setNugetState(s)
    ctx.flash(`${id} removed.`, 'trash')
  }
}

// ------------------------------------------------------------------ grouped rows

type Group = { id: string; refs: PackageRef[]; versions: string[]; latest: string | null; vulnerable: PackageRef['vulnerabilities']; central: boolean }

function groups(state: NugetState): Group[] {
  const map = new Map<string, PackageRef[]>()
  for (const p of state.packages) {
    if (N.project && p.projectId !== N.project) continue
    map.set(p.id.toLowerCase(), [...(map.get(p.id.toLowerCase()) ?? []), p])
  }
  const q = N.filter.trim().toLowerCase()
  return [...map.values()]
    .map((refs) => ({
      id: refs[0].id,
      refs,
      versions: [...new Set(refs.map((r) => r.resolved ?? r.requested ?? '?'))],
      latest: refs.find((r) => r.latest)?.latest ?? null,
      vulnerable: refs.flatMap((r) => r.vulnerabilities).filter((v, i, all) => all.findIndex((x) => x.advisoryUrl === v.advisoryUrl) === i),
      central: refs.some((r) => r.central)
    }))
    .filter((g) => !q || g.id.toLowerCase().includes(q))
    .filter((g) => (N.mode === 'updates' ? !!g.latest : N.mode === 'vulnerable' ? g.vulnerable.length > 0 : true))
    .sort((a, b) => a.id.localeCompare(b.id))
}

const projectName = (id: string) => ctx.projectById(id)?.name ?? id.split(/[\\/]/).pop()

function severityTag(sev: string): HTMLElement {
  const s = sev.toLowerCase()
  return h('span', { class: `tag ${s === 'critical' || s === 'high' ? 'red' : s === 'moderate' ? 'yellow' : ''}` }, sev)
}

function installedTable(state: NugetState): Child {
  const list = groups(state)
  if (!list.length) {
    if (N.mode === 'updates') return empty(state.outdatedAt ? h('span', null, ic('check'), ' Every package is up to date.') : 'Check for updates to see newer versions.', h('br'), !state.outdatedAt ? tb('refresh', 'Check for updates', () => refresh({ outdated: true }), { label: 'Check for updates', disabled: !!state.busy }) : null)
    if (N.mode === 'vulnerable') return empty(state.vulnerableAt ? h('span', null, ic('check'), ' No known vulnerabilities.') : 'Check for vulnerabilities to audit the packages.', h('br'), !state.vulnerableAt ? tb('shield', 'Check for vulnerabilities', () => refresh({ vulnerable: true }), { label: 'Check for vulnerabilities', disabled: !!state.busy }) : null)
    return empty(state.listedAt ? 'No packages match.' : state.busy ? 'Listing packages…' : 'No packages listed yet.')
  }
  return h(
    'table',
    { class: 'grid' },
    h('colgroup', null, h('col', { style: { width: '26px' } }), h('col'), h('col', { style: { width: '16%' } }), h('col', { style: { width: '14%' } }), h('col', { style: { width: '24%' } }), h('col', { style: { width: '54px' } })),
    h('thead', null, h('tr', null, h('th'), h('th', null, 'Package'), h('th', null, 'Version'), h('th', null, 'Latest'), h('th', null, 'Projects'), h('th'))),
    h(
      'tbody',
      null,
      list.map((g) =>
        h(
          'tr',
          {
            class: N.sel?.toLowerCase() === g.id.toLowerCase() ? 'sel' : '',
            onClick: () => select_(g.id, g.refs.map((r) => r.projectId), g.latest ?? g.versions[0])
          },
          h('td', { class: 'ic-cell' }, g.vulnerable.length ? ic('shield') : ic('package')),
          h('td', null, g.id, g.central ? h('span', { class: 'tag blue', title: 'Version set in Directory.Packages.props' }, ' CPM') : null, ' ', ...g.vulnerable.slice(0, 1).map((v) => severityTag(v.severity))),
          h('td', { title: g.versions.join(', ') }, g.versions.length > 1 ? h('span', { class: 'tag yellow', title: `Projects use different versions: ${g.versions.join(', ')}` }, `${g.versions.length} versions`) : g.versions[0]),
          h('td', null, g.latest ? h('span', { class: 'tag green' }, g.latest) : h('span', { class: 'muted' }, state.outdatedAt ? '' : '–')),
          h('td', { class: 'muted', title: g.refs.map((r) => `${projectName(r.projectId)}: ${r.resolved ?? r.requested}`).join('\n') }, g.refs.map((r) => projectName(r.projectId)).join(', ')),
          h(
            'td',
            { class: 'actions-cell' },
            h(
              'span',
              { class: 'row-actions' },
              g.latest ? tb('arrow-up', `Update to ${g.latest}`, () => install(g.id, g.latest!, g.refs.map((r) => r.projectId)), { disabled: !!state.busy }) : null,
              confirmTb(`rm:${g.id}`, 'trash', `Remove ${g.id} from ${g.refs.length} project${g.refs.length === 1 ? '' : 's'}`, '', () => remove(g.id, g.refs.map((r) => r.projectId)), { disabled: !!state.busy })
            )
          )
        )
      )
    )
  )
}

function select_(id: string, projectIds: string[], version: string): void {
  if (N.sel !== id) {
    N.sel = id
    N.version = version
    N.targets = new Set(projectIds)
  }
  void loadVersions(id)
  ctx.redraw()
}

function browseTable(): Child {
  if (N.searching) return empty(`Searching ${N.source || 'the package sources'}…`)
  if (N.results === null) return empty(`Search ${N.source || 'the package sources'} for packages to install.`)
  const several = !N.source && (N.state?.sources?.sources.filter((s) => s.enabled).length ?? 0) > 1
  if (!N.results.length) return empty('No packages found.')
  return h(
    'table',
    { class: 'grid' },
    h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '30%' } }), h('col', { style: { width: '12%' } }), h('col', { style: { width: '10%' } }), h('col')),
    h('thead', null, h('tr', null, h('th'), h('th', null, 'Package'), h('th', null, 'Latest'), h('th', { class: 'num' }, 'Downloads'), h('th', null, 'Description'))),
    h(
      'tbody',
      null,
      N.results.map((r) => {
        const installedIn = (N.state?.packages ?? []).filter((p) => p.id.toLowerCase() === r.id.toLowerCase()).map((p) => p.projectId)
        return h(
          'tr',
          {
            class: N.sel?.toLowerCase() === r.id.toLowerCase() ? 'sel' : '',
            title: `${r.id} ${r.version}\nby ${r.authors}\n${r.description}`,
            onClick: () => select_(r.id, installedIn.length ? installedIn : N.project ? [N.project] : [], r.version)
          },
          h('td', { class: 'ic-cell' }, ic('package')),
          h('td', null, r.id, r.verified ? h('span', { title: 'Verified owner', style: { color: 'var(--c-blue)' } }, ' ✓') : null, installedIn.length ? h('span', { class: 'tag green' }, ' installed') : null, several ? h('span', { class: 'tag', title: 'Found in these package sources' }, r.sources.join(', ')) : null),
          h('td', null, r.version),
          h('td', { class: 'num muted' }, compact(r.totalDownloads)),
          h('td', { class: 'muted' }, r.description)
        )
      })
    )
  )
}

const compact = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}K` : String(n))

function detailsPane(state: NugetState): Child {
  if (!N.sel) return null
  const id = N.sel
  const refs = state.packages.filter((p) => p.id.toLowerCase() === id.toLowerCase())
  const key = `${id.toLowerCase()}|${N.prerelease}`
  const versions = N.versions[key]
  const versionErrors = N.versionErrors[key] ?? []
  const hit = N.results?.find((r) => r.id.toLowerCase() === id.toLowerCase())
  const all = ctx.projects()
  const vulns = refs.flatMap((r) => r.vulnerabilities)
  const installTo = [...N.targets]
  const removeFrom = installTo.filter((p) => refs.some((r) => r.projectId === p))
  const toggle = (p: ProjectInfo) => (v: boolean) => {
    v ? N.targets.add(p.id) : N.targets.delete(p.id)
    ctx.redraw()
  }
  return h(
    'div',
    { class: 'details' },
    h(
      'div',
      { class: 'head' },
      ic('package'),
      h('span', { class: 'name' }, id),
      !hit || hit.sources.includes('nuget.org')
        ? tb('external', 'Open on nuget.org', () => ctx.openUrl(`https://www.nuget.org/packages/${encodeURIComponent(id)}`))
        : null,
      tb('close', 'Close', () => ((N.sel = null), ctx.redraw()))
    ),
    vulns.length
      ? h('div', { class: 'note warn' }, ic('shield'), ' Known vulnerabilities: ', vulns.map((v) => h('a', { href: '#', onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openUrl(v.advisoryUrl)) }, `${v.severity} `)))
      : null,
    versionErrors.length ? h('div', { class: 'note warn' }, ic('warning'), ` Versions could not be read from ${versionErrors.join('; ')}`) : null,
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Version:'),
      versions === 'loading' || !versions
        ? h('span', { class: 'muted' }, 'Loading versions…')
        : select({
            value: N.version,
            options: (versions.length ? versions : [N.version]).filter(Boolean).map((v) => ({ value: v, label: refs.some((r) => r.resolved === v) ? `${v} (installed)` : v })),
            onChange: (v) => ((N.version = v), ctx.redraw())
          }),
      checkbox('Include prerelease', N.prerelease, (v) => {
        N.prerelease = v
        void loadVersions(id)
        ctx.redraw()
      }),
      sep(),
      tb('plus', `Install ${id} ${N.version} into the ticked projects`, () => install(id, N.version, installTo), {
        label: refs.length ? 'Install / Update' : 'Install',
        disabled: !!state.busy || !N.version || !installTo.length
      }),
      removeFrom.length
        ? confirmTb(`rmsel:${id}`, 'trash', `Remove ${id} from the ticked projects`, 'Remove', () => remove(id, removeFrom), { disabled: !!state.busy })
        : null
    ),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Projects:'),
      all.map((p) => {
        const ref = refs.find((r) => r.projectId === p.id)
        return checkbox(`${p.name}${ref ? ` (${ref.resolved ?? ref.requested})` : ''}`, N.targets.has(p.id), toggle(p), p.relPath)
      })
    )
  )
}

// ------------------------------------------------------------------ package sources

const SCOPES: Record<NugetConfigScope, { label: string; tone: string; title: string }> = {
  workspace: { label: 'Workspace', tone: 'blue', title: 'The workspace folder: applies to this workspace only' },
  parent: { label: 'Parent folder', tone: '', title: 'A folder above the workspace' },
  user: { label: 'User', tone: '', title: 'Your user config: applies to every workspace' },
  machine: { label: 'Machine', tone: 'yellow', title: 'A machine-wide config: changing it needs an administrator' }
}

function sourcesTable(state: NugetState): Child {
  const src = state.sources
  if (!src) return empty('Reading package sources…')
  if (!src.sources.length) return empty('No package sources. Add one below (nuget.org is https://api.nuget.org/v3/index.json).')
  return h(
    'table',
    { class: 'grid' },
    h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '22%' } }), h('col'), h('col', { style: { width: '28%' } }), h('col', { style: { width: '78px' } })),
    h('thead', null, h('tr', null, h('th', { title: 'Enabled' }), h('th', null, 'Name'), h('th', null, 'Source'), h('th', null, 'Defined in'), h('th'))),
    h(
      'tbody',
      null,
      src.sources.map((s) => {
        const scope = SCOPES[s.scope]
        return h(
          'tr',
          { class: N.form.editing === s.name ? 'sel' : '', onClick: () => editSource(s), title: 'Select to edit' },
          h(
            'td',
            { class: 'ic-cell' },
            h('input', {
              type: 'checkbox',
              checked: s.enabled,
              title: s.enabled ? 'Enabled: restore, search and updates use it. Untick to disable.' : 'Disabled. Tick to enable.',
              onClick: (e: MouseEvent) => e.stopPropagation(),
              onChange: (e: Event) => void enableSource(s.name, (e.target as HTMLInputElement).checked)
            })
          ),
          h(
            'td',
            { class: s.enabled ? '' : 'muted' },
            ic(s.local ? 'folder' : 'globe'),
            ' ',
            s.name,
            s.credentials !== 'none'
              ? h('span', { class: 'tag', title: `Signs in as ${s.username ?? '(no user name)'}; the password is ${s.credentials === 'clear' ? 'stored in clear text' : 'encrypted'}` }, ' ', ic('key'))
              : null,
            s.credentialNote ? h('span', { class: 'tag yellow', title: s.credentialNote }, ' ', ic('warning')) : null
          ),
          h('td', { class: 'muted', title: s.url }, s.url),
          h('td', { class: 'muted', title: s.file }, h('span', { class: `tag ${scope.tone}`, title: scope.title }, scope.label), ' ', s.configPath),
          h(
            'td',
            { class: 'actions-cell' },
            h(
              'span',
              { class: 'row-actions' },
              tb('file', `Open ${s.configPath}`, () => ctx.openFile(s.file)),
              s.scope === 'machine' ? null : confirmTb(`rmsrc:${s.name}`, 'trash', `Remove ${s.name} from ${s.configPath}`, '', () => removeSource(s.name))
            )
          )
        )
      })
    )
  )
}

function sourceForm(state: NugetState): Child {
  const src = state.sources
  if (!src) return null
  const f = N.form
  const target = f.target === 'user' ? src.user : src.workspace
  const name = f.name.trim()
  const known = src.sources.find((s) => s.name.toLowerCase() === name.toLowerCase())
  const updating = !!known && known.file === target?.file
  const set = (k: 'name' | 'url' | 'username' | 'password') => (v: string) => (N.form[k] = v)
  const where = (t: NugetConfigTarget | null, label: string) => (t ? `${label}: ${t.configPath}${t.exists ? '' : ' (created)'}` : label)
  return h(
    'div',
    { class: 'details' },
    h(
      'div',
      { class: 'head' },
      ic('gear'),
      h('span', { class: 'name' }, f.editing ? `Edit package source ${f.editing}` : 'Add a package source'),
      f.editing || f.name || f.url ? tb('close', 'Clear the form', () => ((N.form = blankForm()), ctx.redraw())) : null
    ),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Name:'),
      field({ value: f.name, set: set('name'), placeholder: 'Contoso', focus: 'srcname', width: '140px', redraw: true }),
      h('span', { class: 'label' }, 'Source:'),
      field({ value: f.url, set: set('url'), placeholder: 'https://…/v3/index.json, or a folder path', focus: 'srcurl', width: '340px', redraw: true, onEnter: saveSource })
    ),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Save in:'),
      select({
        value: f.target,
        options: [
          { value: 'workspace', label: where(src.workspace, 'Workspace'), disabled: !src.workspace },
          { value: 'user', label: where(src.user, 'User') }
        ],
        onChange: (v) => ((N.form.target = v as 'workspace' | 'user'), ctx.redraw()),
        title: 'The workspace nuget.config applies to this workspace (and can be committed); the user config to every workspace.'
      }),
      known && !updating ? h('span', { class: 'muted' }, `Overrides ${known.name} from ${known.configPath}.`) : null
    ),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Credentials:'),
      field({ value: f.username, set: set('username'), placeholder: 'User name (optional)', focus: 'srcuser', width: '140px' }),
      field({ value: f.password, set: set('password'), placeholder: known?.credentials !== 'none' && updating ? 'Password (empty keeps it)' : 'Password or access token', focus: 'srcpass', width: '180px', type: 'password', onEnter: saveSource }),
      h('span', { class: 'muted' }, 'For private feeds such as Azure Artifacts or GitHub Packages.')
    ),
    src.clearTextPasswords && f.target === 'workspace'
      ? h(
          'div',
          { class: 'form-row' },
          h('span', { class: 'note err' }, ic('warning'), ' On this system NuGet keeps passwords in clear text, and the workspace nuget.config is easily committed. Prefer saving credentials in the User config.'),
          checkbox('Store the password in clear text in the workspace config anyway', f.clearTextOk, (v) => ((N.form.clearTextOk = v), ctx.redraw()))
        )
      : null,
    known?.credentialNote ? h('div', { class: 'form-row' }, h('span', { class: 'note err' }, ic('warning'), ' ', known.credentialNote)) : null,
    h(
      'div',
      { class: 'form-row' },
      tb(updating ? 'save' : 'plus', updating ? `Update ${name} in ${target?.configPath}` : `Add ${name || 'the source'} to ${target?.configPath}`, saveSource, {
        label: updating ? 'Update' : 'Add',
        disabled: N.saving || !name || !f.url.trim()
      }),
      src.error ? h('span', { class: 'err', title: src.error }, 'Some NuGet.Config files could not be read.') : null
    )
  )
}

export const nugetTool: ToolModule = {
  id: 'nuget',
  label: 'NuGet',
  title: 'NuGet Package Manager',
  icon: 'package',
  badge() {
    const s = N.state
    if (!s) return null
    const vulnerable = new Set(s.packages.filter((p) => p.vulnerabilities.length).map((p) => p.id.toLowerCase())).size
    if (vulnerable) return { count: vulnerable, tone: 'red' }
    const updates = new Set(s.packages.filter((p) => p.latest).map((p) => p.id.toLowerCase())).size
    return updates ? { count: updates, tone: 'blue' } : null
  },
  onShow() {
    if (!N.loading) void load()
  },
  onRoot() {
    N.state = null
    N.sel = null
    N.project = ''
    N.source = ''
    N.results = null
    N.searchErrors = []
    N.versions = {}
    N.versionErrors = {}
    N.form = blankForm()
  },
  render() {
    const s = N.state
    const countFor = (mode: Mode) => {
      if (!s) return 0
      const saved = N.mode
      N.mode = mode
      const n = groups(s).length
      N.mode = saved
      return n
    }
    const modeBtn = (mode: Mode, label: string, iconName: string) => {
      const n = mode === 'updates' || mode === 'vulnerable' ? countFor(mode) : 0
      return tb(iconName, label, () => ((N.mode = mode), ctx.redraw()), { label: n ? `${label} ${n}` : label, on: N.mode === mode, cls: 'filter-btn' })
    }
    const bar = h(
      'div',
      { class: 'subbar' },
      modeBtn('browse', 'Browse', 'search'),
      modeBtn('installed', 'Installed', 'package'),
      modeBtn('updates', 'Updates', 'arrow-up'),
      modeBtn('vulnerable', 'Vulnerable', 'shield'),
      modeBtn('sources', 'Sources', 'gear'),
      sep(),
      N.mode === 'sources'
        ? [tb('refresh', 'Read the NuGet.Config files again', reloadSources)]
        : N.mode === 'browse'
        ? [
            select({
              value: N.source,
              options: [
                { value: '', label: 'All enabled sources' },
                ...(s?.sources?.sources ?? []).map((x) => ({ value: x.name, label: x.enabled ? x.name : `${x.name} (disabled)` }))
              ],
              onChange: (v) => {
                N.source = v
                if (N.query.trim()) void search()
                else ctx.redraw()
              },
              title: 'Package source',
              width: '180px'
            }),
            field({ value: N.query, set: (v) => (N.query = v), placeholder: `Search ${N.source || 'packages'} (Enter)`, focus: 'nquery', cls: 'search', onEnter: search }),
            checkbox('Prerelease', N.prerelease, (v) => ((N.prerelease = v), void search())),
            tb('search', 'Search', search, { disabled: N.searching || !N.query.trim() })
          ]
        : [
            select({
              value: N.project,
              options: [{ value: '', label: 'All projects' }, ...ctx.projects().map((p) => ({ value: p.id, label: p.name }))],
              onChange: (v) => ((N.project = v), ctx.redraw()),
              title: 'Project'
            }),
            field({ value: N.filter, set: (v) => (N.filter = v), placeholder: 'Filter packages', focus: 'nfilter', cls: 'search', redraw: true }),
            tb('refresh', 'Reload the package list', () => refresh({}), { disabled: !!s?.busy }),
            tb('arrow-up', 'Check the package sources for newer versions (dotnet list package --outdated)', () => refresh({ outdated: true }), { disabled: !!s?.busy, label: 'Check updates' }),
            tb('shield', 'Audit for known vulnerabilities (dotnet list package --vulnerable)', () => refresh({ vulnerable: true }), { disabled: !!s?.busy })
          ],
      tb('output-pane', 'Show the package manager output', () => ctx.showOutput(NUGET_SOURCE))
    )
    const info = !s
      ? null
      : N.mode === 'sources'
        ? h(
            'div',
            { class: 'note' },
            'Restore, install and update checks use every enabled source. Sources come from the NuGet.Config files of the workspace folder and the folders above it, your user config and machine-wide configs; the closest config wins for a name.'
          )
        : N.mode === 'browse' && N.searchErrors.length
          ? h('div', { class: 'note warn', title: N.searchErrors.join('\n') }, ic('warning'), ` Not searched: ${N.searchErrors.join('; ')}`)
          : h(
          'div',
          { class: 'note' },
          s.cpm ? [h('span', { class: 'tag blue' }, 'Central Package Management'), ` Versions live in ${s.cpm.relPath}. `] : null,
          `Listed ${relTime(s.listedAt)}`,
          s.outdatedAt ? ` · updates checked ${relTime(s.outdatedAt)}` : '',
          s.vulnerableAt ? ` · audited ${relTime(s.vulnerableAt)}` : ''
        )
    let body: Child
    if (!s) body = empty(N.loading ? 'Loading packages…' : '')
    else body = N.mode === 'sources' ? sourcesTable(s) : N.mode === 'browse' ? browseTable() : installedTable(s)
    const pane = !s ? null : N.mode === 'sources' ? sourceForm(s) : detailsPane(s)
    return [
      bar,
      s?.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), s.busy) : null,
      s?.error && N.mode !== 'sources' ? h('div', { class: 'note err' }, s.error) : null,
      info,
      h('div', { class: 'split' }, h('div', { class: 'body', dataset: { scroll: 'nuget' } }, body), pane)
    ]
  }
}
