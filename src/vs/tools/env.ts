// 9. Environment: installed SDKs and runtimes with the global.json pin, the HTTPS dev certificate,
// environment variables of each launch profile, and user secrets.
import type { EnvInfo, ProjectInfo, SecretsInfo } from '../../protocol'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { confirmTb, empty, field, ic, kv, relTime, section, select, tb } from '../ui'

const V = {
  info: null as EnvInfo | null,
  loading: false,
  project: '',
  profile: '',
  /** The variables being edited, for project|profile; null when nothing is edited. */
  draft: null as { key: string; rows: [string, string][] } | null,
  secrets: null as (SecretsInfo & { projectId: string }) | null,
  secretsLoading: false,
  reveal: new Set<string>(),
  newKey: '',
  newValue: '',
  edit: null as { key: string; value: string } | null,
  showRuntimes: false
}

async function load(force = false): Promise<void> {
  V.loading = true
  ctx.redraw()
  const info = await ctx.call<EnvInfo>('env.info', { force }, 60000)
  V.loading = false
  if (info) V.info = info
  ctx.redraw()
}

async function pin(version: string | null): Promise<void> {
  const info = await ctx.call<EnvInfo>('env.pinSdk', { version, ...(version ? { rollForward: 'latestFeature' } : {}) }, 60000)
  if (info) {
    V.info = info
    ctx.flash(version ? `global.json pins SDK ${version} (rollForward: latestFeature).` : 'Removed the SDK pin from global.json.', 'check')
    ctx.redraw()
  }
}

async function trust(): Promise<void> {
  ctx.flash('Trusting the HTTPS development certificate. Confirm the system prompt if one appears.', 'cert', 10000)
  const r = await ctx.call<{ ok: boolean; message: string }>('env.trustCert', {}, 180000)
  if (r) r.ok ? ctx.flash(r.message, 'check') : ctx.banner(r.message, 'warning')
  await load(true)
}

// ------------------------------------------------------------------ the project both editors use

function editable(): ProjectInfo[] {
  return ctx.projects().filter((p) => p.runnable || p.launchProfiles.length || p.userSecretsId)
}

function currentProject(): ProjectInfo | undefined {
  const list = editable()
  return list.find((p) => p.id === V.project) ?? list.find((p) => p.kind === 'web') ?? list[0]
}

async function loadSecrets(p: ProjectInfo): Promise<void> {
  V.secretsLoading = true
  const r = await ctx.call<SecretsInfo>('secrets.get', { projectId: p.id })
  V.secretsLoading = false
  V.secrets = r ? { ...r, projectId: p.id } : null
  ctx.redraw()
}

async function secretsCall(name: string, input: Record<string, unknown>, p: ProjectInfo, done?: string): Promise<boolean> {
  const r = await ctx.call<SecretsInfo>(name, { projectId: p.id, ...input })
  if (!r) return false
  V.secrets = { ...r, projectId: p.id }
  if (name === 'secrets.init') await ctx.refresh(true)
  if (done) ctx.flash(done, 'key')
  ctx.redraw()
  return true
}

// ------------------------------------------------------------------ sections

function sdkSection(info: EnvInfo): Child[] {
  const g = info.globalJson
  const pinned = g?.sdkVersion ?? null
  const rows = [...info.sdks].reverse().map((s) =>
    h(
      'tr',
      {
        class: s.version === info.activeSdk ? 'sel' : '',
        onContextmenu: (e: MouseEvent) => {
          e.preventDefault()
          ctx.openMenu(e.clientX, e.clientY, [{ label: `Pin ${s.version} in global.json`, icon: 'check', action: () => pin(s.version) }])
        }
      },
      h('td', { class: 'ic-cell' }, s.version === info.activeSdk ? ic('check') : null),
      h('td', null, s.version, s.version === pinned ? h('span', { class: 'tag blue' }, ' pinned') : null),
      h('td', { class: 'muted' }, s.path),
      h('td', { class: 'actions-cell' }, h('span', { class: 'row-actions' }, tb(null, `Pin ${s.version} in global.json`, () => pin(s.version), { label: 'Pin' })))
    )
  )
  return [
    section('.NET SDKs', h('span', { class: 'muted' }, `checked ${relTime(info.checkedAt)}`), tb('refresh', 'Check again', () => load(true), { disabled: V.loading })),
    kv([
      ['In this workspace', info.activeSdk ? `SDK ${info.activeSdk}` : h('span', { style: { color: 'var(--log-err)' } }, info.activeSdkError ?? 'unknown')],
      [
        'global.json',
        g
          ? h(
              'span',
              null,
              h('a', { href: '#', onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openFile(g.file)) }, g.relPath),
              pinned ? ` · sdk ${pinned}` : ' · no sdk pin',
              g.rollForward ? ` · rollForward ${g.rollForward}` : '',
              g.allowPrerelease !== null ? ` · allowPrerelease ${g.allowPrerelease}` : '',
              pinned ? h('span', null, ' ', confirmTb('unpin', 'close', 'Remove the sdk pin from global.json', 'Unpin', () => pin(null))) : null
            )
          : h('span', { class: 'muted' }, 'none: the newest installed SDK is used. Pin one from the list.')
      ]
    ]),
    h(
      'table',
      { class: 'grid' },
      h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '22%' } }), h('col'), h('col', { style: { width: '44px' } })),
      h('tbody', null, rows)
    )
  ]
}

function runtimeSection(info: EnvInfo): Child[] {
  const byName = new Map<string, string[]>()
  for (const r of info.runtimes) byName.set(r.name, [...(byName.get(r.name) ?? []), r.version])
  return [
    section('Runtimes'),
    h(
      'table',
      { class: 'grid' },
      h('colgroup', null, h('col', { style: { width: '34%' } }), h('col')),
      h('tbody', null, [...byName].map(([name, versions]) => h('tr', null, h('td', null, name), h('td', { class: 'muted', title: versions.join('\n') }, [...versions].reverse().join(', ')))))
    )
  ]
}

function certSection(info: EnvInfo): Child[] {
  const c = info.devCert
  const iconName = c.state === 'trusted' ? 'pass' : c.state === 'unknown' ? 'info' : 'warning'
  const label = { trusted: 'Trusted', untrusted: 'Not trusted', missing: 'No certificate', unknown: 'Unknown' }[c.state]
  return [
    section('HTTPS development certificate'),
    h(
      'div',
      { class: 'form-row' },
      ic(iconName),
      h('b', null, label),
      h('span', { class: 'muted', style: { flex: '1', minWidth: '120px' } }, c.detail),
      c.state !== 'trusted' ? tb('cert', 'dotnet dev-certs https --trust', trust, { label: c.state === 'missing' ? 'Create and trust' : 'Trust' }) : null
    )
  ]
}

function envSection(p: ProjectInfo | undefined): Child[] {
  const head = section('Launch profile environment')
  if (!p) return [head, empty('No runnable projects.')]
  const profiles = p.launchProfiles
  if (!profiles.length) return [head, projectRow(p), h('div', { class: 'note' }, `${p.name} has no Properties/launchSettings.json profiles.`)]
  const profile = profiles.find((x) => x.name === V.profile) ?? profiles.find((x) => x.runnable) ?? profiles[0]
  const draftKey = `${p.id}|${profile.name}`
  const saved = Object.entries(profile.environmentVariables)
  const draft = V.draft?.key === draftKey ? V.draft : null
  const rows = draft ? draft.rows : saved
  const dirty = !!draft && JSON.stringify(draft.rows.filter(([k]) => k.trim())) !== JSON.stringify(saved)
  const startDraft = () => (V.draft?.key === draftKey ? V.draft : (V.draft = { key: draftKey, rows: saved.map(([k, v]) => [k, v]) }))
  const save = async () => {
    if (!draft) return
    const variables = Object.fromEntries(draft.rows.filter(([k]) => k.trim()))
    const r = await ctx.call<{ project: ProjectInfo }>('launch.setEnv', { projectId: p.id, profile: profile.name, variables })
    if (r) {
      ctx.replaceProject(r.project)
      V.draft = null
      ctx.flash(`Saved ${profile.name}'s variables in launchSettings.json. Restart ${p.name} to use them.`, 'check')
    }
  }
  return [
    head,
    h(
      'div',
      { class: 'form-row' },
      projectPicker(p),
      h('span', { class: 'label' }, 'Profile:'),
      select({
        value: profile.name,
        options: profiles.map((x) => ({ value: x.name, label: x.runnable ? x.name : `${x.name} (${x.commandName})` })),
        onChange: (v) => ((V.profile = v), (V.draft = null), ctx.redraw())
      }),
      tb('plus', 'Add a variable', () => (startDraft().rows.push(['', '']), ctx.redraw()), { label: 'Add' }),
      tb('check', 'Save to launchSettings.json', save, { label: 'Save', disabled: !dirty }),
      tb('close', 'Discard changes', () => ((V.draft = null), ctx.redraw()), { disabled: !draft })
    ),
    rows.length
      ? h(
          'table',
          { class: 'grid' },
          h('colgroup', null, h('col', { style: { width: '38%' } }), h('col'), h('col', { style: { width: '30px' } })),
          h(
            'tbody',
            null,
            rows.map(([k, v], i) =>
              h(
                'tr',
                null,
                h('td', null, field({ value: k, set: (x) => (startDraft().rows[i] = [x, startDraft().rows[i][1]]), placeholder: 'NAME', focus: `ek${i}`, redraw: true })),
                h('td', null, field({ value: v, set: (x) => (startDraft().rows[i] = [startDraft().rows[i][0], x]), placeholder: 'value', focus: `ev${i}`, redraw: true })),
                h('td', { class: 'actions-cell' }, tb('trash', `Remove ${k}`, () => (startDraft().rows.splice(i, 1), ctx.redraw())))
              )
            )
          )
        )
      : h('div', { class: 'note' }, `${profile.name} sets no environment variables.`),
    dirty ? h('div', { class: 'note warn' }, 'Unsaved changes. Comments in launchSettings.json are not kept when it is saved.') : null
  ]
}

function projectPicker(p: ProjectInfo): Child {
  return [
    h('span', { class: 'label' }, 'Project:'),
    select({
      value: p.id,
      options: editable().map((x) => ({ value: x.id, label: x.name })),
      onChange: (v) => {
        V.project = v
        V.profile = ''
        V.draft = null
        V.secrets = null
        V.reveal.clear()
        ctx.redraw()
      }
    })
  ]
}

function projectRow(p: ProjectInfo): Child {
  return h('div', { class: 'form-row' }, projectPicker(p))
}

function secretsSection(p: ProjectInfo | undefined): Child[] {
  const head = section('User secrets')
  if (!p) return [head]
  if (!p.userSecretsId)
    return [
      head,
      h(
        'div',
        { class: 'form-row' },
        h('span', { class: 'muted' }, `${p.name} has no UserSecretsId.`),
        tb('key', 'dotnet user-secrets init: adds a UserSecretsId to the project file', () => secretsCall('secrets.init', {}, p, 'User secrets initialized.'), { label: 'Initialize user secrets' })
      )
    ]
  if (!V.secrets || V.secrets.projectId !== p.id) {
    if (!V.secretsLoading) setTimeout(() => void loadSecrets(p))
    return [head, h('div', { class: 'note' }, 'Loading secrets…')]
  }
  const s = V.secrets
  const entries = Object.entries(s.values).sort(([a], [b]) => a.localeCompare(b))
  const add = async () => {
    if (!V.newKey.trim()) return
    if (await secretsCall('secrets.set', { key: V.newKey, value: V.newValue }, p, `Saved ${V.newKey.trim()}.`)) {
      V.newKey = ''
      V.newValue = ''
      ctx.redraw()
    }
  }
  return [
    head,
    h('div', { class: 'note', title: s.file ?? '' }, `UserSecretsId ${s.userSecretsId} · stored outside the repository in your profile. Values are hidden until you show them.`),
    entries.length
      ? h(
          'table',
          { class: 'grid' },
          h('colgroup', null, h('col', { style: { width: '38%' } }), h('col'), h('col', { style: { width: '58px' } })),
          h(
            'tbody',
            null,
            entries.map(([k, v]) => {
              const editing = V.edit?.key === k
              const shown = V.reveal.has(k)
              return h(
                'tr',
                null,
                h('td', { class: 'mono' }, k),
                h(
                  'td',
                  { class: 'secret', onDblclick: () => ((V.edit = { key: k, value: v }), ctx.redraw()) },
                  editing
                    ? field({
                        value: V.edit!.value,
                        set: (x) => (V.edit = { key: k, value: x }),
                        focus: `sv:${k}`,
                        type: shown ? 'text' : 'password',
                        onEnter: async () => {
                          if (await secretsCall('secrets.set', { key: k, value: V.edit!.value }, p, `Saved ${k}.`)) V.edit = null
                          ctx.redraw()
                        }
                      })
                    : shown
                      ? v
                      : '••••••••'
                ),
                h(
                  'td',
                  { class: 'actions-cell' },
                  tb('eye', shown ? 'Hide the value' : 'Show the value', () => (shown ? V.reveal.delete(k) : V.reveal.add(k), ctx.redraw()), { on: shown }),
                  confirmTb(`sec:${k}`, 'trash', `Remove ${k}`, '', () => secretsCall('secrets.remove', { key: k }, p, `Removed ${k}.`))
                )
              )
            })
          )
        )
      : h('div', { class: 'note' }, 'No secrets yet.'),
    h(
      'div',
      { class: 'form-row' },
      field({ value: V.newKey, set: (x) => (V.newKey = x), placeholder: 'Key, e.g. ConnectionStrings:Default', focus: 'snk', width: '38%' }),
      field({ value: V.newValue, set: (x) => (V.newValue = x), placeholder: 'Value', focus: 'snv', type: 'password', width: '38%', onEnter: add }),
      tb('plus', 'Set the secret', add, { label: 'Set' })
    ),
    V.edit ? h('div', { class: 'note' }, 'Enter saves the edited value.') : h('div', { class: 'note' }, 'Double-click a value to change it.')
  ]
}

export const envTool: ToolModule = {
  id: 'env',
  label: 'Environment',
  title: 'Environment',
  icon: 'gear',
  badge() {
    const info = V.info
    if (!info) return null
    const problems = (info.devCert.state !== 'trusted' && info.devCert.state !== 'unknown' ? 1 : 0) + (info.activeSdk ? 0 : 1)
    return problems ? { count: problems, tone: 'yellow' } : null
  },
  onShow() {
    if (!V.info && !V.loading) void load()
  },
  onRoot() {
    V.info = null
    V.project = ''
    V.profile = ''
    V.draft = null
    V.secrets = null
    V.reveal.clear()
  },
  render() {
    const info = V.info
    const p = currentProject()
    if (!info)
      return [h('div', { class: 'body', dataset: { scroll: 'env' } }, empty(V.loading ? 'Reading dotnet --info…' : ''), envSection(p), secretsSection(p))]
    return [
      h(
        'div',
        { class: 'body', dataset: { scroll: 'env' } },
        sdkSection(info),
        certSection(info),
        envSection(p),
        secretsSection(p),
        V.showRuntimes ? runtimeSection(info) : h('div', { class: 'note' }, tb('chevron-right', 'Show installed runtimes', () => ((V.showRuntimes = true), ctx.redraw()), { label: `Installed runtimes (${info.runtimes.length})` }))
      )
    ]
  }
}
