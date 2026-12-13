// 14. Publish, laid out like Visual Studio's Publish page: pick a project and one of its publish
// profiles, see the summary (target, location, configuration, framework, deployment mode,
// runtime), Publish, and follow it. New profiles come from the same wizard steps (Target,
// Specific target, settings); "Show all settings" edits every option; Import reads an Azure
// .publishsettings. Profiles are Visual Studio's .pubxml files, so both tools share them.
import type { AzureResource, AzureResourceKind, ProjectInfo, PublishProfile, PublishRecord, PublishState, PublishTarget } from '../../protocol'
import { PUBLISH_SOURCE } from '../../protocol'
import {
  RUNTIMES,
  TARGET_LABEL,
  azureTargetOf,
  containerOf,
  defaultProfileName,
  folderKey,
  folderOf,
  ftpTarget,
  imageRef,
  isTrue,
  needsPassword,
  newProfileProperties,
  resolveFolder,
  resourceIdOf,
  settingsOf,
  validProfileName
} from '../../lib/publish'
import { ctx, type MenuItem, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { checkbox, empty, field, ic, kv, relTime, section, select, sep, tb } from '../ui'

type Mode = 'summary' | 'edit' | 'new' | 'import'

type Draft = {
  /** null for a new profile. */
  file: string | null
  projectId: string
  name: string
  target: PublishTarget
  props: Record<string, string>
  original: Record<string, string>
  password: string
  savePassword: boolean
  hasPassword: boolean
}

type Choice = { id: string; target: PublishTarget | 'azure' | 'registry' | 'iis' | 'import'; variant?: string; icon: string; title: string; text: string }

const F = {
  state: null as PublishState | null,
  loading: false,
  projectId: null as string | null,
  file: null as string | null,
  mode: 'summary' as Mode,
  draft: null as Draft | null,
  /** Wizard: 0 target, 1 specific target, 2 settings. */
  step: 0,
  group: null as Choice | null,
  choice: null as Choice | null,
  password: '',
  remember: true,
  error: null as string | null,
  importPath: '',
  importText: '',
  importName: '',
  azure: {} as Partial<Record<AzureResourceKind, { list: AzureResource[]; error: string | null; loading: boolean }>>,
  /** The publish this panel started, to flash its result. */
  watching: null as string | null
}

// ---------------------------------------------------------------- state

export function setPublishState(state: PublishState): void {
  const root = ctx.discovery()?.root
  if (root && state.root && root.toLowerCase() !== state.root.toLowerCase()) return
  F.state = state
  if (F.watching && !state.active) {
    const done = state.history.find((r) => r.id === F.watching)
    if (done) {
      F.watching = null
      if (done.status === 'succeeded') ctx.flash(`Published ${done.projectName} (${done.profileName}).`, 'check')
      else if (done.status === 'failed') ctx.flash(`Publish failed: ${done.error ?? 'see the output'}`, 'error', 6000)
    }
  }
  ctx.redraw()
}

async function load(force = false): Promise<void> {
  F.loading = true
  ctx.redraw()
  const s = await ctx.call<PublishState>('publish.get', force ? { force } : {}, 60000)
  F.loading = false
  if (s) setPublishState(s)
  else ctx.redraw()
  if (s && !s.tools) void ctx.call<PublishState>('publish.tools', {}, 120000).then((t) => t && setPublishState(t))
}

/** Opens the window on a project (Solution Explorer: Publish…). */
export function publishProject(projectId: string): void {
  F.projectId = projectId
  F.file = null
  F.mode = 'summary'
  F.error = null
}

const publishable = (): ProjectInfo[] => {
  const all = ctx.projects().filter((p) => p.kind !== 'test')
  return [...all.filter((p) => p.runnable), ...all.filter((p) => !p.runnable)]
}

function currentProject(): ProjectInfo | undefined {
  const list = publishable()
  const s = F.state
  return (
    list.find((p) => p.id === F.projectId) ??
    list.find((p) => s?.history.some((r) => r.projectId === p.id && s.profiles.some((x) => x.file === r.file))) ??
    list.find((p) => s?.profiles.some((x) => x.projectId === p.id)) ??
    list.find((p) => p.kind === 'web' || p.kind === 'blazor') ??
    list[0]
  )
}

const profilesOf = (projectId: string): PublishProfile[] => (F.state?.profiles ?? []).filter((p) => p.projectId === projectId)

function currentProfile(project: ProjectInfo | undefined): PublishProfile | undefined {
  if (!project) return undefined
  const list = profilesOf(project.id)
  const lastUsed = F.state?.history.find((r) => list.some((p) => p.file === r.file))?.file
  return list.find((p) => p.file === F.file) ?? list.find((p) => p.file === lastUsed) ?? list[0]
}

/** Runs a request that answers the new state; errors show in the window. */
async function act<T extends { state: PublishState } | PublishState>(name: string, input: Record<string, unknown>, done?: string): Promise<T | undefined> {
  F.error = null
  const r = await ctx.tryCall<T>(name, input, 120000)
  if (!r.ok) {
    F.error = r.error
    ctx.redraw()
    return undefined
  }
  setPublishState('state' in r.value ? r.value.state : (r.value as PublishState))
  if (done) ctx.flash(done, 'check')
  return r.value
}

// ---------------------------------------------------------------- publish

async function publish(p: PublishProfile): Promise<void> {
  F.error = null
  const input: { file: string; password?: string } = { file: p.file }
  if (F.password) input.password = F.password
  if (F.password && F.remember) {
    const saved = await ctx.tryCall<PublishState>('publish.setPassword', { file: p.file, password: F.password }, 30000)
    if (!saved.ok) ctx.flash(saved.error, 'warning', 6000)
  }
  const r = await ctx.tryCall<PublishRecord>('publish.run', input, 60000)
  if (!r.ok) {
    F.error = r.error
    return ctx.redraw()
  }
  F.password = ''
  F.watching = r.value.id
  ctx.redraw()
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    ctx.flash('Copied.', 'copy')
  } catch {
    ctx.flash(text, 'info', 10000)
  }
}

async function workflow(p: PublishProfile): Promise<void> {
  const r = await ctx.tryCall<{ file: string }>('publish.workflow', { file: p.file }, 60000)
  if (!r.ok) {
    F.error = r.error
    return ctx.redraw()
  }
  ctx.flash(`Wrote ${r.value.file.split(/[\\/]/).slice(-3).join('/')}`, 'workflow', 5000)
  await ctx.openFile(r.value.file)
  void ctx.refresh(true)
}

// ---------------------------------------------------------------- labels

const PORTABLE = 'Portable'

function targetTitle(p: { target: PublishTarget; properties: Record<string, string> }): string {
  const id = (p.properties._TargetId ?? '').toLowerCase()
  const base = TARGET_LABEL[p.target]
  if ((p.target === 'azure-webapp' || p.target === 'azure-functions') && id.endsWith('linux')) return `${base} (Linux)`
  if (p.target === 'azure-webapp' || p.target === 'azure-functions') return `${base}${id ? ' (Windows)' : ''}`
  if (p.target === 'container') {
    const c = containerOf(p.properties, '')
    if (!c.registry) return 'Local Docker'
    if (/\.azurecr\.io$/i.test(c.registry)) return 'Azure Container Registry'
    if (/(^|\.)docker\.io$/i.test(c.registry)) return 'Docker Hub'
  }
  return base
}

const TARGET_ICON: Record<PublishTarget, string> = {
  folder: 'folder',
  ftp: 'ftp',
  webdeploy: 'server',
  package: 'package',
  container: 'container',
  'azure-webapp': 'cloud',
  'azure-functions': 'cloud',
  'azure-containerapp': 'cloud',
  other: 'publish'
}

/** Where a profile publishes to, for the summary. */
function locationOf(p: { target: PublishTarget; properties: Record<string, string> }, project: ProjectInfo): string {
  const props = p.properties
  const projectDir = project.id.replace(/[\\/][^\\/]+$/, '')
  switch (p.target) {
    case 'folder':
      return resolveFolder(props, projectDir, project.targetFrameworks[0] ?? '')
    case 'ftp':
      return ftpTarget(props.PublishUrl ?? '', props.FtpSitePath ?? '')?.display ?? '(no server)'
    case 'webdeploy':
      return `${props.MSDeployServiceURL || '(no server)'} · ${props.DeployIisAppPath || '(no site)'}`
    case 'package':
      return props.PackageLocation || '(no location)'
    case 'container': {
      const c = containerOf(props, project.name)
      return c.tags.map((t) => imageRef(c, t)).join(', ')
    }
    case 'azure-webapp':
    case 'azure-functions':
    case 'azure-containerapp': {
      const t = azureTargetOf(props)
      return t.name ? `${t.name}${t.slot ? `/${t.slot}` : ''}${t.resourceGroup ? ` (${t.resourceGroup})` : ''}` : '(no app picked)'
    }
    default:
      return props.PublishUrl || props.PublishDir || ''
  }
}

const deploymentLabel = (props: Record<string, string>) => (settingsOf(props).selfContained ? 'Self-contained' : 'Framework-dependent')

// ---------------------------------------------------------------- summary

function statusLine(p: PublishProfile): Child {
  const s = F.state!
  if (s.active && s.active.file === p.file)
    return h(
      'div',
      { class: 'busy' },
      h('span', { class: 'bar' }),
      s.active.step ?? 'Publishing…',
      s.active.errors ? h('span', { class: 'tag red' }, `${s.active.errors} error${s.active.errors === 1 ? '' : 's'}`) : null,
      s.active.warnings ? h('span', { class: 'tag yellow' }, `${s.active.warnings} warning${s.active.warnings === 1 ? '' : 's'}`) : null,
      tb('stop', 'Cancel the publish', () => ctx.call('publish.cancel', {}), { label: 'Cancel' })
    )
  const last = s.history.find((r) => r.file === p.file)
  if (!last) return h('div', { class: 'status' }, ic('info'), 'Ready to publish.')
  const when = `${relTime(last.startedAt)}${last.durationMs ? ` (${(last.durationMs / 1000).toFixed(1)} s)` : ''}`
  if (last.status === 'succeeded')
    return h('div', { class: 'status ok' }, ic('pass'), `Publish succeeded ${when}.`, last.warnings ? h('span', { class: 'tag yellow' }, `${last.warnings} warning${last.warnings === 1 ? '' : 's'}`) : null)
  if (last.status === 'cancelled') return h('div', { class: 'status' }, ic('skip'), `Publish cancelled ${when}.`)
  return h('div', { class: 'status bad', title: last.error ?? '' }, ic('error'), `Publish failed ${when}: `, h('span', null, last.error ?? 'see the output'))
}

/**
 * Opens the local folder the profile's files land in: the destination of a Folder profile, the
 * package's folder, or the folder the files are published to before they are uploaded.
 */
function openTargetButton(p: PublishProfile, location: string): Child {
  const what =
    p.target === 'folder' ? location : p.target === 'package' ? 'the package folder' : 'the local publish output (what is uploaded)'
  return tb('folder-open', `Open ${what} in File Explorer`, () => openTarget(p), { label: 'Open folder' })
}

async function openTarget(p: PublishProfile): Promise<void> {
  const r = await ctx.tryCall<{ opened: boolean; path: string }>('publish.openTarget', { file: p.file })
  if (!r.ok) ctx.flash(r.error, 'info', 8000)
  else if (!r.value.opened) ctx.banner(`Could not open ${r.value.path}.`, 'warning')
}

function resultActions(p: PublishProfile, project: ProjectInfo): Child[] {
  const last = F.state?.history.find((r) => r.file === p.file && r.status === 'succeeded')
  const location = locationOf(p, project)
  const site = p.properties.SiteUrlToLaunchAfterPublish?.trim() || last?.siteUrl || ''
  const out: Child[] = []
  out.push(openTargetButton(p, location))
  if (site) out.push(tb('globe', `Open ${site}`, () => ctx.openUrl(site), { label: 'Open site' }))
  out.push(tb('copy', 'Copy the target location', () => copy(last?.location ?? location), { label: 'Copy location' }))
  out.push(tb('output-pane', 'Show the publish output', () => ctx.showOutput(PUBLISH_SOURCE), { label: 'Output' }))
  return out
}

function moreMenu(p: PublishProfile, e: MouseEvent): void {
  const busy = !!F.state?.active
  const items: MenuItem[] = [
    { label: 'Show All Settings', icon: 'gear', action: () => startEdit(p) },
    { label: 'Rename…', icon: 'properties', action: () => startEdit(p, true) },
    { label: 'Duplicate', icon: 'copy', action: () => act<{ state: PublishState; profile: PublishProfile }>('publish.duplicate', { file: p.file }).then((r) => r && (F.file = r.profile.file)) },
    { label: 'Open Profile File', icon: 'file-code', action: () => ctx.openFile(p.file) },
    { label: 'Open Target Folder in File Explorer', icon: 'folder-open', action: () => openTarget(p) },
    'sep',
    { label: 'Generate GitHub Actions Workflow', icon: 'workflow', action: () => workflow(p) },
    ...(p.hasPassword ? [{ label: 'Forget Saved Password', icon: 'key', action: () => act('publish.setPassword', { file: p.file, password: null }, 'Password forgotten.') } as MenuItem] : []),
    'sep',
    { label: 'Delete Profile', icon: 'trash', disabled: busy, action: () => (F.file = p.file, deleteArmed = Date.now() + 4000, ctx.redraw(), setTimeout(() => ctx.redraw(), 4100)) }
  ]
  ctx.openMenu(e.clientX, e.clientY, items)
}

/** The More menu arms the Delete button in the card for a few seconds. */
let deleteArmed = 0

function summary(p: PublishProfile, project: ProjectInfo): Child[] {
  const s = F.state!
  const props = p.properties
  const settings = settingsOf(props)
  const running = !!s.active
  const mine = s.active?.file === p.file
  const user = props.UserName?.trim()
  const askPassword = needsPassword(p.target, props) && !p.hasPassword && !mine
  const options = [
    settings.singleFile && 'Produce single file',
    settings.readyToRun && 'ReadyToRun',
    settings.trimmed && 'Trimmed',
    p.target === 'folder' && isTrue(props.DeleteExistingFiles) && 'Delete existing files',
    p.target === 'webdeploy' && props.SkipExtraFilesOnServer?.toLowerCase() === 'false' && 'Remove additional files at destination'
  ].filter(Boolean) as string[]
  const tools = s.tools
  const missing =
    (p.target === 'ftp' && tools && !tools.curl && 'FTP uploads need curl, which is not on PATH.') ||
    (p.target === 'webdeploy' && tools && !tools.msdeploy && 'Web Deploy is not installed (msdeploy.exe). Install Web Deploy 4 to publish to IIS.') ||
    (['azure-webapp', 'azure-functions'].includes(p.target) && tools && !tools.az && !(p.hasPassword && user) && 'Deploying needs the Azure CLI (az, signed in with az login), or the app\'s publish profile: Import it to deploy with its credentials.') ||
    (p.target === 'azure-containerapp' && tools && !tools.az && 'Azure Container Apps need the Azure CLI (az, signed in with az login).') ||
    (p.target === 'container' && containerOf(props, project.name).method === 'dockerfile' && tools && !tools.docker && 'A Dockerfile build needs Docker, which is not on PATH.') ||
    (p.target === 'container' && !containerOf(props, project.name).registry && tools && !tools.docker && 'Publishing to the local Docker needs Docker running.') ||
    null
  const deleteNow = deleteArmed > Date.now() && F.file === p.file

  const card = h(
    'div',
    { class: 'pub-card' },
    h(
      'div',
      { class: 'head' },
      ic(TARGET_ICON[p.target]),
      h('span', { class: 'name' }, p.name),
      h('span', { class: 'tag blue' }, targetTitle(p)),
      h('span', { style: { flex: '1' } }),
      tb('publish', `Publish ${project.name} with ${p.name}`, () => publish(p), { label: 'Publish', cls: 'primary', disabled: running || (askPassword && !F.password) }),
      tb('gear', 'Show all settings', () => startEdit(p), { label: 'Show all settings', disabled: mine }),
      h('button', { class: 'tb', title: 'More actions', 'aria-label': 'More actions', onClick: (e: MouseEvent) => (e.stopPropagation(), moreMenu(p, e)) }, ic('caret-down'), 'More'),
      deleteNow
        ? tb('trash', `Delete ${p.name}.pubxml and its saved password`, () => {
            deleteArmed = 0
            return act('publish.delete', { file: p.file }, 'Profile deleted.').then(() => (F.file = null))
          }, { label: 'Confirm delete', cls: 'armed' })
        : null
    ),
    statusLine(p),
    askPassword
      ? h(
          'div',
          { class: 'form-row', style: { padding: '0' } },
          ic('key'),
          h('span', { class: 'label' }, `Password for ${user}:`),
          field({ value: F.password, set: (v) => (F.password = v), focus: 'pub-pass', type: 'password', width: '180px', redraw: true, onEnter: () => F.password && publish(p) }),
          checkbox('Remember', F.remember, (v) => ((F.remember = v), ctx.redraw()), 'Keep it in Orca\'s encrypted secrets')
        )
      : null,
    missing ? h('div', { class: 'note warn', style: { padding: '0' } }, ic('warning'), ' ', missing) : null,
    h('div', { class: 'actions' }, resultActions(p, project))
  )

  const rows: [string, Child][] = [
    ['Target', h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } }, ic(TARGET_ICON[p.target]), targetTitle(p))],
    ['Target location', h('span', { class: 'mono', title: locationOf(p, project) }, locationOf(p, project))],
    ['Configuration', settings.configuration],
    ['Target framework', settings.targetFramework || `${project.targetFrameworks[0] ?? '?'} (project)`],
    ['Deployment mode', deploymentLabel(props)],
    ['Target runtime', settings.runtime || PORTABLE]
  ]
  if (options.length) rows.push(['File publish options', options.join(' · ')])
  if (p.target === 'container' || p.target === 'azure-containerapp') rows.push(['Container build', containerOf(props, project.name).method === 'dockerfile' ? 'Dockerfile (docker build)' : '.NET SDK (no Dockerfile)'])
  if (user) rows.push(['User name', h('span', null, user, ' ', p.hasPassword ? h('span', { class: 'tag green' }, 'password saved') : h('span', { class: 'tag' }, 'no password saved'))])
  if (props.SiteUrlToLaunchAfterPublish) rows.push(['Site URL', h('a', { class: 'file-link', href: '#', onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openUrl(props.SiteUrlToLaunchAfterPublish)) }, props.SiteUrlToLaunchAfterPublish)])
  rows.push(['Profile', h('a', { class: 'file-link', href: '#', title: p.file, onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openFile(p.file)) }, `${p.name}.pubxml`)])

  const history = s.history.filter((r) => r.file === p.file).slice(0, 10)
  return [
    card,
    section('Summary'),
    kv(rows),
    history.length
      ? [
          section('Publish history'),
          h(
            'table',
            { class: 'grid' },
            h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '150px' } }), h('col', { style: { width: '70px' } }), h('col')),
            h('thead', null, h('tr', null, h('th'), h('th', null, 'When'), h('th', null, 'Time'), h('th', null, 'Result'))),
            h(
              'tbody',
              null,
              history.map((r) =>
                h(
                  'tr',
                  { title: r.error ?? r.location ?? '' },
                  h('td', { class: 'ic-cell' }, ic(r.status === 'succeeded' ? 'pass' : r.status === 'failed' ? 'error' : r.status === 'running' ? 'running' : 'skip')),
                  h('td', { class: 'muted' }, new Date(r.startedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })),
                  h('td', { class: 'muted' }, r.durationMs ? `${(r.durationMs / 1000).toFixed(1)} s` : ''),
                  h('td', { class: 'muted' }, r.status === 'failed' ? h('span', { class: 'err' }, r.error ?? 'failed') : r.location ?? r.status)
                )
              )
            )
          )
        ]
      : null
  ]
}

// ---------------------------------------------------------------- settings form (edit and new)

function startEdit(p: PublishProfile, focusName = false): void {
  F.mode = 'edit'
  F.error = null
  F.draft = { file: p.file, projectId: p.projectId, name: p.name, target: p.target, props: { ...p.properties }, original: { ...p.properties }, password: '', savePassword: true, hasPassword: p.hasPassword }
  ctx.redraw()
  if (focusName) setTimeout(() => document.querySelector<HTMLInputElement>('[data-focus="pub-name"]')?.select(), 0)
}

const set = (k: string, v: string) => {
  if (F.draft) F.draft.props[k] = v
}
const val = (k: string) => F.draft?.props[k] ?? ''

/** A text field bound to a draft property. */
const propField = (k: string, placeholder = '', width?: string, type?: string) =>
  field({ value: val(k), set: (v) => set(k, v), placeholder, focus: `pub-${k}`, width, type, redraw: true })

const propCheck = (k: string, label: string, title = '', invert = false, disabled = false) => {
  const on = invert ? !isTrue(val(k)) && val(k) !== '' : isTrue(val(k))
  const box = checkbox(label, on, (v) => (set(k, String(invert ? !v : v)), ctx.redraw()), title)
  if (disabled) box.querySelector('input')?.setAttribute('disabled', '')
  return box
}

const hint = (text: Child, warn = false) => h('span', { class: `hint ${warn ? 'warn' : ''}` }, text)

const fieldsGrid = (rows: ([string, Child] | null)[]) =>
  h(
    'div',
    { class: 'fields' },
    rows.filter((r): r is [string, Child] => !!r).flatMap(([k, v]) => [h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)])
  )

function azureKindOf(target: PublishTarget): AzureResourceKind {
  return target === 'azure-functions' ? 'functionapp' : target === 'azure-containerapp' ? 'containerapp' : 'webapp'
}

async function loadAzure(kind: AzureResourceKind): Promise<void> {
  F.azure[kind] = { list: F.azure[kind]?.list ?? [], error: null, loading: true }
  ctx.redraw()
  const r = await ctx.tryCall<{ resources: AzureResource[]; error: string | null }>('publish.azure', { kind }, 120000)
  F.azure[kind] = r.ok ? { list: r.value.resources, error: r.value.error, loading: false } : { list: [], error: r.error, loading: false }
  ctx.redraw()
}

/** Azure: the app picked (from the Azure CLI's list or typed in) is kept as ResourceId and URLs. */
function setAzureApp(target: PublishTarget, t: { subscription: string | null; resourceGroup: string; name: string; slot: string | null }, host?: string | null): void {
  const containerapp = target === 'azure-containerapp'
  set('ResourceId', t.name || t.resourceGroup ? resourceIdOf(containerapp ? 'containerapp' : 'site', t) : '')
  if (!containerapp) set('PublishUrl', t.name ? `https://${t.name}${t.slot ? `-${t.slot}` : ''}.scm.azurewebsites.net/` : '')
  const site = host ? `https://${host}` : !containerapp && t.name ? `https://${t.name}${t.slot ? `-${t.slot}` : ''}.azurewebsites.net` : ''
  // A site URL typed in by hand stays; one Orca Dot Net filled in follows the app.
  const current = val('SiteUrlToLaunchAfterPublish')
  if (site && (host || !current || /\.azurewebsites\.net\/?$/i.test(current))) set('SiteUrlToLaunchAfterPublish', site)
}

function azureFields(d: Draft): ([string, Child] | null)[] {
  const kind = azureKindOf(d.target)
  const a = F.azure[kind]
  const t = azureTargetOf(d.props)
  const update = (patch: Partial<typeof t>) => setAzureApp(d.target, { ...t, ...patch })
  const noun = kind === 'functionapp' ? 'Function app' : kind === 'containerapp' ? 'Container app' : 'App Service'
  return [
    [
      noun,
      [
        select({
          value: a?.list.find((x) => x.name === t.name && x.resourceGroup.toLowerCase() === t.resourceGroup.toLowerCase())?.id ?? '',
          options: [{ value: '', label: a?.loading ? 'Loading…' : a?.list.length ? `Pick a ${noun.toLowerCase()}…` : 'Look up with the Azure CLI →' }, ...(a?.list ?? []).map((x) => ({ value: x.id, label: `${x.name} (${x.resourceGroup})${/linux/i.test(x.kind) ? ' · Linux' : ''}` }))],
          onChange: (id) => {
            const x = a?.list.find((r) => r.id === id)
            if (!x) return
            const parsed = azureTargetOf({ ResourceId: x.id })
            setAzureApp(d.target, { subscription: parsed.subscription, resourceGroup: x.resourceGroup, name: x.name, slot: parsed.slot }, x.host)
            if (d.target !== 'azure-containerapp' && /linux/i.test(x.kind)) set('_TargetId', d.target === 'azure-functions' ? 'AzureFunctionsLinux' : 'AzureWebAppLinux')
            ctx.redraw()
          },
          disabled: !!a?.loading || !a?.list.length,
          title: 'Apps of the subscription the Azure CLI is signed in to'
        }),
        tb('refresh', 'List them with the Azure CLI (az … list)', () => loadAzure(kind), { label: a?.list.length ? '' : 'Look up', disabled: !!a?.loading }),
        a?.error ? hint(a.error, true) : null
      ]
    ],
    ['Resource group', field({ value: t.resourceGroup, set: (v) => update({ resourceGroup: v.trim() }), focus: 'pub-rg', placeholder: 'my-resource-group', redraw: true })],
    ['Name', field({ value: t.name, set: (v) => update({ name: v.trim() }), focus: 'pub-app', placeholder: kind === 'containerapp' ? 'my-container-app' : 'my-app', redraw: true })],
    kind === 'containerapp' ? null : ['Deployment slot', field({ value: t.slot ?? '', set: (v) => update({ slot: v.trim() || null }), focus: 'pub-slot', placeholder: 'production (leave empty)' })]
  ]
}

function registryFields(d: Draft, project: ProjectInfo): ([string, Child] | null)[] {
  const c = containerOf(d.props, project.name)
  const acr = F.azure.acr
  const dockerfile = c.method === 'dockerfile'
  return [
    [
      'Registry',
      [
        field({ value: c.registry, set: (v) => set('ContainerRegistry', v.trim()), focus: 'pub-registry', placeholder: d.target === 'azure-containerapp' ? 'myregistry.azurecr.io' : 'empty: the local Docker', redraw: true }),
        /\.azurecr\.io$/i.test(c.registry) || d.props._TargetId === 'AzureContainerRegistry' || d.target === 'azure-containerapp'
          ? [
              select({
                value: acr?.list.find((x) => x.host === c.registry)?.id ?? '',
                options: [{ value: '', label: acr?.loading ? 'Loading…' : acr?.list.length ? 'Pick a registry…' : 'Azure registries →' }, ...(acr?.list ?? []).map((x) => ({ value: x.id, label: x.host ?? x.name }))],
                onChange: (id) => {
                  const x = acr?.list.find((r) => r.id === id)
                  if (x?.host) set('ContainerRegistry', x.host)
                  ctx.redraw()
                },
                disabled: !acr?.list.length
              }),
              tb('refresh', 'List the Azure container registries (az acr list)', () => loadAzure('acr'), { disabled: !!acr?.loading })
            ]
          : null,
        acr?.error ? hint(acr.error, true) : null,
        /(^|\.)docker\.io$/i.test(c.registry) ? hint('Docker Hub repositories are <user>/<name>.') : null
      ]
    ],
    ['Repository', [propField('ContainerRepository', c.repository), hint(`Image: ${imageRef(c)}`)]],
    ['Tags', [field({ value: c.tags.join(';'), set: (v) => set('ContainerImageTags', v.trim()), focus: 'pub-tags', placeholder: 'latest', redraw: true }), hint('Separate several tags with ;')]],
    [
      'Build with',
      select({
        value: dockerfile ? 'DockerDesktop' : 'NetSdk',
        options: [
          { value: 'NetSdk', label: '.NET SDK container support (no Dockerfile)' },
          { value: 'DockerDesktop', label: 'Dockerfile (docker build and push)' }
        ],
        onChange: (v) => (set('ContainerPublishMethod', v), ctx.redraw())
      })
    ],
    c.registry ? ['User name', [propField('UserName', /\.azurecr\.io$/i.test(c.registry) ? 'empty: sign in with the Azure CLI' : 'registry user'), hint('With no user, the stored Docker credentials (docker login) are used.')]] : null
  ]
}

function passwordRow(d: Draft): [string, Child] | null {
  if (!val('UserName').trim()) return null
  return [
    'Password',
    [
      field({ value: d.password, set: (v) => (d.password = v), focus: 'pub-password', type: 'password', placeholder: d.hasPassword ? '(saved; type to replace)' : '', width: '180px' }),
      checkbox('Save password', d.savePassword, (v) => ((d.savePassword = v), ctx.redraw()), 'In Orca\'s encrypted secrets, never in the .pubxml')
    ]
  ]
}

function siteRows(d: Draft): ([string, Child] | null)[] {
  if (d.target === 'package' || d.target === 'folder') return []
  return [['Site URL', [propField('SiteUrlToLaunchAfterPublish', 'https://… (optional)'), hint('Offered as "Open site" once it is published.')]]]
}

/** The fields of the target itself: location, server, app or registry. */
function targetFields(d: Draft, project: ProjectInfo): ([string, Child] | null)[] {
  const tfm = project.targetFrameworks[0] ?? ''
  const projectDir = project.id.replace(/[\\/][^\\/]+$/, '')
  switch (d.target) {
    case 'folder': {
      const key = folderKey(d.props)
      return [
        ['Folder location', [field({ value: folderOf(d.props, tfm), set: (v) => set(key, v), focus: 'pub-folder', placeholder: 'bin\\Release\\net8.0\\publish\\', redraw: true }), hint(`Resolves to ${resolveFolder(d.props, projectDir, tfm)}`)]],
        ['', propCheck('DeleteExistingFiles', 'Delete all existing files prior to publish')]
      ]
    }
    case 'ftp': {
      const t = ftpTarget(val('PublishUrl'), val('FtpSitePath'))
      return [
        ['Server', [propField('PublishUrl', 'ftp://ftp.example.com or ftps://…'), hint(t ? `Uploads to ${t.display}${t.tls ? ' (TLS)' : ''}` : 'ftps:// encrypts the connection (explicit TLS).', !t && !!val('PublishUrl'))]],
        ['Site path', propField('FtpSitePath', 'site/wwwroot')],
        ['', propCheck('FtpPassiveMode', 'Passive mode')],
        ['User name', propField('UserName', 'anonymous')],
        passwordRow(d),
        ...siteRows(d)
      ]
    }
    case 'webdeploy':
      return [
        ['Server', [propField('MSDeployServiceURL', 'https://server:8172/msdeploy.axd or server'), hint('Needs Web Deploy on this machine and the Web Management Service on the server.')]],
        ['Site name', propField('DeployIisAppPath', 'Default Web Site/MyApp')],
        ['User name', propField('UserName', 'DOMAIN\\user')],
        passwordRow(d),
        ['', propCheck('AllowUntrustedCertificate', 'Allow untrusted certificate', 'For a server with a self-signed certificate')],
        ['', propCheck('SkipExtraFilesOnServer', 'Remove additional files at destination', 'Delete files on the server that are not in the publish', true)],
        ...siteRows(d)
      ]
    case 'package':
      return [
        ['Package location', [propField('PackageLocation', 'bin\\Release\\package\\App.zip'), hint('A Web Deploy package (zip with deploy.cmd) to import into IIS.')]],
        ['Site name', propField('DeployIisAppPath', 'Default Web Site/MyApp')]
      ]
    case 'container':
      return registryFields(d, project)
    case 'azure-webapp':
    case 'azure-functions': {
      const zipCreds = !!val('UserName').trim()
      return [
        ...azureFields(d),
        zipCreds
          ? ['Deploy with', h('span', null, 'the app\'s publish profile credentials (zip deploy to ', h('span', { class: 'mono' }, val('PublishUrl')), ')')]
          : ['Deploy with', hint('The Azure CLI (az webapp deploy): run az login first. To use the app\'s publish profile credentials instead, Import its .publishsettings.')],
        zipCreds ? ['User name', propField('UserName')] : null,
        zipCreds ? passwordRow(d) : null,
        ...siteRows(d)
      ]
    }
    case 'azure-containerapp':
      return [...azureFields(d), ...registryFields(d, project), ...siteRows(d)]
    default:
      return [['Method', h('span', { class: 'mono' }, val('WebPublishMethod') || '(none)')], ['', hint('Orca Dot Net runs dotnet publish with this profile as it is.')]]
  }
}

/** Configuration, framework, deployment mode, runtime and the file publish options. */
function settingsFields(d: Draft, project: ProjectInfo): ([string, Child] | null)[] {
  const s = settingsOf(d.props)
  const tfms = [...new Set([...project.targetFrameworks, ...(s.targetFramework ? [s.targetFramework] : [])])]
  const ridSet = !!s.runtime
  const container = d.target === 'container' || d.target === 'azure-containerapp'
  return [
    [
      'Configuration',
      select({
        value: s.configuration,
        options: [...new Set(['Release', 'Debug', s.configuration])].map((c) => ({ value: c, label: c })),
        onChange: (v) => (set('Configuration', v), set('LastUsedBuildConfiguration', v), ctx.redraw())
      })
    ],
    [
      'Target framework',
      select({
        value: s.targetFramework,
        options: [{ value: '', label: `${project.targetFrameworks[0] ?? ''} (the project's)` }, ...tfms.map((t) => ({ value: t, label: t }))],
        onChange: (v) => (set('TargetFramework', v), ctx.redraw())
      })
    ],
    [
      'Deployment mode',
      [
        select({
          value: s.selfContained ? 'true' : 'false',
          options: [
            { value: 'false', label: 'Framework-dependent' },
            { value: 'true', label: 'Self-contained' }
          ],
          onChange: (v) => {
            set('SelfContained', v)
            if (v === 'false') set('PublishTrimmed', '')
            ctx.redraw()
          }
        }),
        s.selfContained && !ridSet ? hint('Self-contained needs a target runtime: pick one below.', true) : null
      ]
    ],
    [
      'Target runtime',
      [
        select({
          value: s.runtime,
          options: [{ value: '', label: PORTABLE }, ...[...new Set([...RUNTIMES, ...(s.runtime ? [s.runtime] : [])])].map((r) => ({ value: r, label: r }))],
          onChange: (v) => {
            set('RuntimeIdentifier', v)
            if (!v) {
              set('PublishSingleFile', '')
              set('PublishReadyToRun', '')
            }
            ctx.redraw()
          }
        }),
        container && ridSet && !/^linux/.test(s.runtime) ? hint('Container images need a Linux runtime (linux-x64, linux-arm64…).', true) : null
      ]
    ],
    container
      ? null
      : [
          'File publish options',
          [
            propCheck('PublishSingleFile', 'Produce single file', 'Bundle the app into one executable (needs a target runtime)', false, !ridSet),
            propCheck('PublishReadyToRun', 'Enable ReadyToRun compilation', 'Precompile for faster startup (needs a target runtime)', false, !ridSet),
            propCheck('PublishTrimmed', 'Trim unused code', 'Remove unused framework code (self-contained only)', false, !s.selfContained),
            !ridSet ? hint('Single file and ReadyToRun need a target runtime; trimming needs self-contained.') : null
          ]
        ]
  ]
}

/** What a target still needs before it can be saved; null when complete. */
function missingField(d: Draft, project: ProjectInfo): string | null {
  if (!validProfileName(d.name.trim())) return 'Enter a profile name (it becomes the .pubxml file name).'
  const t = azureTargetOf(d.props)
  switch (d.target) {
    case 'ftp':
      return ftpTarget(val('PublishUrl')) ? null : 'Enter the FTP server.'
    case 'webdeploy':
      return !val('MSDeployServiceURL').trim() ? 'Enter the server.' : !val('DeployIisAppPath').trim() ? 'Enter the site name.' : null
    case 'package':
      return val('PackageLocation').trim() ? null : 'Enter where the package goes.'
    case 'azure-webapp':
    case 'azure-functions':
      return t.name && t.resourceGroup ? null : 'Pick the app, or enter its resource group and name.'
    case 'azure-containerapp':
      return !(t.name && t.resourceGroup) ? 'Pick the container app, or enter its resource group and name.' : !containerOf(d.props, project.name).registry ? 'Pick the registry the app pulls from.' : null
    case 'container': {
      const repo = containerOf(d.props, project.name).repository
      return /^[a-z0-9][a-z0-9._/-]*$/.test(repo) ? null : 'The repository is lower case letters, digits, . _ - and /.'
    }
    default:
      return null
  }
}

async function saveDraft(): Promise<void> {
  const d = F.draft
  if (!d) return
  const project = ctx.projectById(d.projectId)
  if (!project) return
  // New profiles write every property; edits send only what changed ('' removes one).
  const properties: Record<string, string> = {}
  for (const [k, v] of Object.entries(d.props)) if (d.file === null ? v !== '' : (d.original[k] ?? '') !== v) properties[k] = v
  const input: Record<string, unknown> = { projectId: d.projectId, name: d.name.trim(), properties }
  if (d.file) input.file = d.file
  if (d.password) {
    input.password = d.password
    input.savePassword = d.savePassword
  } else if (!d.savePassword && d.hasPassword) input.savePassword = false
  const r = await act<{ profile: PublishProfile; state: PublishState }>('publish.save', input, d.file ? 'Profile saved.' : 'Profile created.')
  if (!r) return
  F.file = r.profile.file
  F.projectId = r.profile.projectId
  F.mode = 'summary'
  F.draft = null
  F.step = 0
  ctx.redraw()
}

function editForm(project: ProjectInfo): Child[] {
  const d = F.draft!
  const missing = missingField(d, project)
  const isNew = d.file === null
  return [
    isNew ? wizardSteps() : null,
    section(isNew ? `${targetTitleOfDraft(d)}: settings` : `${d.name}: all settings`),
    fieldsGrid([['Profile name', field({ value: d.name, set: (v) => (d.name = v), focus: 'pub-name', placeholder: 'FolderProfile', redraw: true })], ...targetFields(d, project)]),
    section('Deployment'),
    fieldsGrid(settingsFields(d, project)),
    F.error ? h('div', { class: 'note err' }, F.error) : null,
    h(
      'div',
      { class: 'wizard-foot' },
      missing ? h('span', { class: 'note warn', style: { flex: '1', padding: '0' } }, missing) : h('span', { style: { flex: '1' } }),
      isNew ? tb(null, 'Back to the target', () => ((F.step = F.group && F.group.id !== F.choice?.id ? 1 : 0), (F.mode = 'new'), ctx.redraw()), { label: 'Back' }) : null,
      tb(null, 'Discard the changes', cancelForm, { label: 'Cancel' }),
      tb(isNew ? 'check' : 'save', isNew ? 'Create the profile' : 'Save the profile', saveDraft, { label: isNew ? 'Finish' : 'Save', cls: 'primary', disabled: !!missing })
    )
  ]
}

function cancelForm(): void {
  F.mode = 'summary'
  F.draft = null
  F.step = 0
  F.error = null
  ctx.redraw()
}

const targetTitleOfDraft = (d: Draft) => targetTitle({ target: d.target, properties: d.props })

// ---------------------------------------------------------------- new profile wizard

const TOP: Choice[] = [
  { id: 'azure', target: 'azure', icon: 'cloud', title: 'Azure', text: 'App Service, Azure Functions or Azure Container Apps.' },
  { id: 'registry', target: 'registry', icon: 'container', title: 'Docker Container Registry', text: 'Azure Container Registry, Docker Hub, another registry or the local Docker.' },
  { id: 'folder', target: 'folder', icon: 'folder', title: 'Folder', text: 'A local folder or a network share.' },
  { id: 'ftp', target: 'ftp', icon: 'ftp', title: 'FTP/FTPS Server', text: 'Upload the published files to an FTP server.' },
  { id: 'iis', target: 'iis', icon: 'server', title: 'Web Server (IIS)', text: 'Web Deploy to IIS, or a Web Deploy package.' },
  { id: 'import', target: 'import', icon: 'restore', title: 'Import Profile', text: 'An Azure .publishsettings file (Download publish profile).' }
]

const SPECIFIC: Record<string, Choice[]> = {
  azure: [
    { id: 'app-win', target: 'azure-webapp', variant: 'windows', icon: 'cloud', title: 'Azure App Service (Windows)', text: 'A web app on Windows.' },
    { id: 'app-linux', target: 'azure-webapp', variant: 'linux', icon: 'cloud', title: 'Azure App Service (Linux)', text: 'A web app on Linux.' },
    { id: 'fn-win', target: 'azure-functions', variant: 'windows', icon: 'cloud', title: 'Azure Functions (Windows)', text: 'A function app on Windows.' },
    { id: 'fn-linux', target: 'azure-functions', variant: 'linux', icon: 'cloud', title: 'Azure Functions (Linux)', text: 'A function app on Linux.' },
    { id: 'aca', target: 'azure-containerapp', icon: 'container', title: 'Azure Container Apps', text: 'Build an image, push it to a registry and update the container app.' }
  ],
  registry: [
    { id: 'acr', target: 'container', variant: 'acr', icon: 'cloud', title: 'Azure Container Registry', text: 'Signs in with the Azure CLI, or a registry user.' },
    { id: 'dockerhub', target: 'container', variant: 'dockerhub', icon: 'container', title: 'Docker Hub', text: 'docker.io/<user>/<name>.' },
    { id: 'registry', target: 'container', variant: 'registry', icon: 'container', title: 'Other Docker Registry', text: 'Any registry host (GitHub, GitLab, a private one).' },
    { id: 'local', target: 'container', variant: 'local', icon: 'container', title: 'Local Docker', text: 'Load the image into the Docker on this machine.' }
  ],
  iis: [
    { id: 'webdeploy', target: 'webdeploy', icon: 'server', title: 'Web Deploy', text: 'Publish straight to an IIS server (Web Management Service).' },
    { id: 'package', target: 'package', icon: 'package', title: 'Web Deploy Package', text: 'A zip to import into IIS later.' }
  ]
}

function startNew(): void {
  F.mode = 'new'
  F.step = 0
  F.group = null
  F.choice = null
  F.draft = null
  F.error = null
  ctx.redraw()
}

function wizardSteps(): Child {
  const labels = ['Target', 'Specific target', 'Settings']
  const active = F.mode === 'edit' ? 2 : F.step
  const hasSpecific = !!F.group && !!SPECIFIC[F.group.id]
  return h(
    'div',
    { class: 'steps' },
    labels
      .filter((_, i) => i !== 1 || hasSpecific || active === 1)
      .flatMap((l, i, all) => [h('span', { class: labels.indexOf(l) === active ? 'on' : '' }, l), i < all.length - 1 ? h('span', null, '›') : null])
  )
}

function choose(c: Choice, project: ProjectInfo): void {
  if (c.target === 'import') {
    F.mode = 'import'
    F.importName = ''
    return ctx.redraw()
  }
  if (SPECIFIC[c.target]) {
    F.group = c
    F.step = 1
    return ctx.redraw()
  }
  const target = c.target as PublishTarget
  F.choice = c
  const props = newProfileProperties(target, { kind: project.kind, tfm: project.targetFrameworks[0] ?? '', projectName: project.name, variant: c.variant })
  F.draft = {
    file: null,
    projectId: project.id,
    name: defaultProfileName(target, profilesOf(project.id).map((p) => p.name)),
    target,
    props,
    original: {},
    password: '',
    savePassword: true,
    hasPassword: false
  }
  F.mode = 'edit'
  F.step = 2
  F.error = null
  if (target.startsWith('azure') && !F.azure[azureKindOf(target)] && F.state?.tools?.az) void loadAzure(azureKindOf(target))
  ctx.redraw()
}

function wizard(project: ProjectInfo): Child[] {
  const choices = F.step === 1 && F.group ? SPECIFIC[F.group.id] : TOP
  const intro = F.step === 1 && F.group ? `Which ${F.group.title} target?` : `Where are you publishing ${project.name}?`
  return [
    wizardSteps(),
    section(intro),
    h(
      'div',
      { class: 'targets' },
      choices.map((c) =>
        h(
          'button',
          { class: `target-card ${F.choice?.id === c.id ? 'on' : ''}`, onClick: () => choose(c, project), title: c.text },
          ic(c.icon),
          h('div', null, h('div', { class: 't' }, c.title), h('div', { class: 'd' }, c.text))
        )
      )
    ),
    h(
      'div',
      { class: 'wizard-foot' },
      F.step === 1 ? tb(null, 'Back to the targets', () => ((F.step = 0), (F.group = null), ctx.redraw()), { label: 'Back' }) : null,
      tb(null, 'Close the wizard', cancelForm, { label: 'Cancel' })
    )
  ]
}

// ---------------------------------------------------------------- import

function importForm(project: ProjectInfo): Child[] {
  return [
    section(`Import a publish profile into ${project.name}`),
    h(
      'div',
      { class: 'note' },
      'In the Azure portal, open the app and choose ',
      h('b', null, 'Download publish profile'),
      '. Orca Dot Net makes a Web Deploy, an FTP and a Zip Deploy profile from it and keeps the passwords in Orca\'s encrypted secrets.'
    ),
    fieldsGrid([
      [
        'File',
        [
          h('input', {
            type: 'file',
            accept: '.publishsettings,.xml',
            onChange: (e: Event) => {
              const file = (e.target as HTMLInputElement).files?.[0]
              if (!file) return
              void file.text().then((text) => {
                F.importText = text
                F.importName = file.name
                ctx.redraw()
              })
            }
          }),
          F.importName ? hint(`Read ${F.importName}.`) : null
        ]
      ],
      ['or its path', field({ value: F.importPath, set: (v) => (F.importPath = v), focus: 'pub-import', placeholder: 'C:\\Users\\me\\Downloads\\my-app.PublishSettings', redraw: true })]
    ]),
    F.error ? h('div', { class: 'note err' }, F.error) : null,
    h(
      'div',
      { class: 'wizard-foot' },
      tb(null, 'Back to the targets', startNew, { label: 'Back' }),
      tb(null, 'Cancel', cancelForm, { label: 'Cancel' }),
      tb('check', 'Create the profiles', () => importNow(project), { label: 'Import', cls: 'primary', disabled: !F.importText && !F.importPath.trim() })
    )
  ]
}

async function importNow(project: ProjectInfo): Promise<void> {
  const input: Record<string, unknown> = { projectId: project.id }
  if (F.importText) input.content = F.importText
  else input.path = F.importPath.trim()
  const r = await act<{ profiles: PublishProfile[]; state: PublishState }>('publish.import', input)
  if (!r) return
  ctx.flash(`Imported ${r.profiles.length} profile${r.profiles.length === 1 ? '' : 's'}.`, 'check')
  F.file = r.profiles[0]?.file ?? null
  F.importText = ''
  F.importPath = ''
  F.importName = ''
  F.mode = 'summary'
  ctx.redraw()
}

// ---------------------------------------------------------------- the window

export const publishTool: ToolModule = {
  id: 'publish',
  label: 'Publish',
  title: 'Publish',
  icon: 'publish',
  badge() {
    return F.state?.active ? { count: 1, tone: 'blue' } : null
  },
  onShow() {
    if (!F.loading) void load()
  },
  onRoot() {
    F.state = null
    F.projectId = null
    F.file = null
    F.mode = 'summary'
    F.draft = null
    F.azure = {}
  },
  render() {
    const s = F.state
    const projects = publishable()
    const project = currentProject()
    const profiles = project ? profilesOf(project.id) : []
    const profile = currentProfile(project)
    const editing = F.mode !== 'summary'

    const bar = h(
      'div',
      { class: 'subbar' },
      h('span', { class: 'label' }, 'Project:'),
      select({
        value: project?.id ?? '',
        options: projects.map((p) => ({ value: p.id, label: p.name })),
        onChange: (v) => ((F.projectId = v), (F.file = null), cancelForm()),
        disabled: editing || !projects.length,
        title: project?.relPath ?? ''
      }),
      h('span', { class: 'label' }, 'Profile:'),
      select({
        value: profile?.file ?? '',
        options: profiles.length ? profiles.map((p) => ({ value: p.file, label: `${p.name} (${targetTitle(p)})` })) : [{ value: '', label: '(none)' }],
        onChange: (v) => ((F.file = v), (F.error = null), ctx.redraw()),
        disabled: editing || !profiles.length,
        width: '260px'
      }),
      tb('plus', 'Add a publish profile', startNew, { label: 'New', disabled: editing || !project }),
      tb('restore', 'Import a publish profile (.publishsettings)', () => ((F.mode = 'import'), (F.error = null), ctx.redraw()), { label: 'Import', disabled: editing || !project }),
      sep(),
      tb('refresh', 'Read the profiles again and look for the tools (az, docker, curl, Web Deploy)', async () => {
        await load(true)
        const t = await ctx.call<PublishState>('publish.tools', {}, 120000)
        if (t) setPublishState(t)
      }, { disabled: F.loading }),
      tb('output-pane', 'Show the publish output', () => ctx.showOutput(PUBLISH_SOURCE))
    )

    if (!s) return [bar, empty(F.loading ? 'Reading publish profiles…' : '')]
    if (!project) return [bar, empty(h('div', { class: 'big' }, 'Nothing to publish'), 'This workspace has no project to publish.')]

    let body: Child[]
    if (F.mode === 'new') body = wizard(project)
    else if (F.mode === 'import') body = importForm(project)
    else if (F.mode === 'edit' && F.draft) body = editForm(ctx.projectById(F.draft.projectId) ?? project)
    else if (!profile)
      body = [
        empty(
          h('div', { class: 'big' }, `Publish ${project.name}`),
          'Add a publish profile to publish to a folder, an FTP server, IIS, a container registry or Azure.',
          h('br'),
          tb('plus', 'Add a publish profile', startNew, { label: 'Add a publish profile', cls: 'primary' }),
          ' ',
          tb('restore', 'Import a .publishsettings file', () => ((F.mode = 'import'), ctx.redraw()), { label: 'Import profile' })
        )
      ]
    else body = summary(profile, project)

    const otherActive = s.active && (!profile || s.active.file !== profile.file) && F.mode === 'summary'
    return [
      bar,
      otherActive ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), `${s.active!.projectName} (${s.active!.profileName}): ${s.active!.step ?? 'publishing…'}`, tb('stop', 'Cancel', () => ctx.call('publish.cancel', {}), { label: 'Cancel' })) : null,
      F.error && F.mode === 'summary' ? h('div', { class: 'note err' }, F.error) : null,
      h('div', { class: 'body', dataset: { scroll: 'publish' } }, body)
    ]
  }
}
