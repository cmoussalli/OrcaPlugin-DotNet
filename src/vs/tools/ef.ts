// 8. EF Core: pick the migrations project, startup project and DbContext; list migrations
// (applied or pending); add one, update the database (to the latest or to a chosen migration),
// remove the last one, and generate a SQL script to save.
import type { EfMigration, EfState, ProjectInfo } from '../../protocol'
import { EF_SOURCE } from '../../protocol'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { checkbox, confirmTb, empty, field, ic, relTime, select, sep, tb } from '../ui'

const F = {
  state: null as EfState | null,
  loading: false,
  sel: null as string | null,
  name: '',
  idempotent: false
}

const usesEf = (p: ProjectInfo) => p.packages.some((x) => /EntityFrameworkCore/i.test(x))

export function setEfState(state: EfState): void {
  const root = ctx.discovery()?.root
  if (root && state.root && root.toLowerCase() !== state.root.toLowerCase()) return
  F.state = state
  ctx.redraw()
}

async function load(): Promise<void> {
  F.loading = true
  let s = await ctx.call<EfState>('ef.get', {})
  if (s && !s.tool) s = await ctx.call<EfState>('ef.checkTool', {}, 60000)
  F.loading = false
  if (!s) return
  setEfState(s)
  if (s.tool?.version && !s.listedAt && !s.busy && ctx.projects().some(usesEf)) void act('ef.refresh', {})
}

/** Runs an EF request; the worker posts busy and result states, errors show in the window. */
async function act(name: string, input: Record<string, unknown>, done?: string): Promise<void> {
  const r = await ctx.tryCall<EfState>(name, input, 600000)
  if (r.ok) {
    setEfState(r.value)
    if (done) ctx.flash(done, 'database')
  } else if (F.state) {
    F.state = { ...F.state, error: r.error, busy: null }
    ctx.redraw()
  } else ctx.banner(r.error)
}

async function script(from?: string, to?: string): Promise<void> {
  ctx.flash('Generating the SQL script…', 'database')
  const r = await ctx.tryCall<{ sql: string }>('ef.script', { from, to, idempotent: F.idempotent }, 600000)
  if (!r.ok) {
    if (F.state) F.state = { ...F.state, error: r.error }
    return ctx.redraw()
  }
  const name = `${to || 'migrations'}${F.idempotent ? '.idempotent' : ''}.sql`
  if (await ctx.saveAs(r.value.sql, name)) ctx.flash('SQL script saved.', 'check')
}

async function choose(patch: { efProject?: string; efStartup?: string; efContext?: string }): Promise<void> {
  await ctx.setPrefs(patch)
  if (F.state?.tool?.version) await act('ef.refresh', {})
}

function migrationRow(m: EfMigration, index: number, all: EfMigration[]): HTMLElement {
  const busy = !!F.state?.busy
  const previous = index > 0 ? all[index - 1].id : '0'
  return h(
    'tr',
    {
      class: F.sel === m.id ? 'sel' : '',
      title: m.id,
      onClick: () => ((F.sel = m.id), ctx.redraw()),
      onContextmenu: (e: MouseEvent) => {
        e.preventDefault()
        F.sel = m.id
        ctx.redraw()
        ctx.openMenu(e.clientX, e.clientY, [
          { label: `Update Database to '${m.name}'`, icon: 'database', disabled: busy, action: () => act('ef.update', { target: m.id }, `Database at ${m.name}.`) },
          { label: `Script '${m.name}' Only`, icon: 'format', disabled: busy, action: () => script(previous, m.id) },
          { label: `Script From '${m.name}' to Latest`, icon: 'format', disabled: busy, action: () => script(m.id) }
        ])
      }
    },
    h('td', { class: 'ic-cell' }, m.applied === true ? ic('pass') : m.applied === false ? ic('notrun') : ic('skip')),
    h('td', null, m.name),
    h('td', { class: 'muted mono' }, m.id.split('_')[0]),
    h('td', { class: 'muted' }, m.applied === true ? 'Applied' : m.applied === false ? 'Pending' : 'Unknown'),
    h(
      'td',
      { class: 'actions-cell' },
      h('span', { class: 'row-actions' }, tb('database', `Update the database to ${m.name}`, () => act('ef.update', { target: m.id }, `Database at ${m.name}.`), { disabled: busy }))
    )
  )
}

export const efTool: ToolModule = {
  id: 'ef',
  label: 'EF Core',
  title: 'Entity Framework Core',
  icon: 'database',
  badge() {
    const pending = (F.state?.migrations ?? []).filter((m) => m.applied === false).length
    return pending ? { count: pending, tone: 'yellow' } : null
  },
  onShow() {
    if (!F.loading) void load()
  },
  onRoot() {
    F.state = null
    F.sel = null
  },
  render() {
    const s = F.state
    const prefs = ctx.prefs()
    const projects = ctx.projects()
    const candidates = projects.filter(usesEf)
    const project = projects.find((p) => p.relPath === prefs?.efProject) ?? candidates[0]
    const startups = projects.filter((p) => p.runnable)
    const startup = projects.find((p) => p.relPath === prefs?.efStartup) ?? (project?.runnable ? project : startups.find(usesEf) ?? startups.find((p) => p.kind === 'web' || p.kind === 'worker') ?? project)
    const busy = !!s?.busy
    const toolMissing = s?.tool && !s.tool.version

    const bar = h(
      'div',
      { class: 'subbar' },
      h('span', { class: 'label' }, 'Project:'),
      select({
        value: project?.relPath ?? '',
        options: [
          ...candidates.map((p) => ({ value: p.relPath, label: p.name })),
          ...projects.filter((p) => !usesEf(p)).map((p) => ({ value: p.relPath, label: `${p.name} (no EF reference)` }))
        ],
        onChange: (v) => choose({ efProject: v, efContext: '' }),
        disabled: busy || !projects.length,
        title: 'The project that holds the DbContext and migrations'
      }),
      h('span', { class: 'label' }, 'Startup:'),
      select({
        value: startup?.relPath ?? '',
        options: projects.map((p) => ({ value: p.relPath, label: p.name })),
        onChange: (v) => choose({ efStartup: v }),
        disabled: busy || !projects.length,
        title: 'The project EF Core runs to build the DbContext (its configuration and connection string)'
      }),
      s?.contexts.length
        ? [
            h('span', { class: 'label' }, 'Context:'),
            select({
              value: s.contexts.find((c) => c.name === prefs?.efContext || c.fullName === prefs?.efContext)?.name ?? s.contexts[0].name,
              options: s.contexts.map((c) => ({ value: c.name, label: c.name })),
              onChange: (v) => choose({ efContext: v }),
              disabled: busy,
              title: s.contexts.map((c) => c.fullName).join('\n')
            })
          ]
        : null,
      tb('refresh', 'Read the contexts and migrations again (builds the projects)', () => act('ef.refresh', {}), { disabled: busy || !!toolMissing || !project }),
      tb('output-pane', 'Show the dotnet ef output', () => ctx.showOutput(EF_SOURCE))
    )

    if (!s) return [bar, empty(F.loading ? 'Checking for the dotnet-ef tool…' : '')]
    if (toolMissing)
      return [
        bar,
        s.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), s.busy) : null,
        s.error ? h('div', { class: 'note err' }, s.error) : null,
        empty(
          h('div', { class: 'big' }, 'dotnet-ef is not installed'),
          'Migrations need the EF Core command-line tool.',
          h('br'),
          tb('plus', 'dotnet tool install dotnet-ef (local if the repo has a tool manifest, else global)', () => act('ef.installTool', {}, 'dotnet-ef installed.'), { label: 'Install dotnet-ef', disabled: busy }),
          tb('refresh', 'Check again', () => act('ef.checkTool', {}), { label: 'Check again', disabled: busy })
        )
      ]
    if (!candidates.length && !prefs?.efProject)
      return [bar, empty(h('div', { class: 'big' }, 'No EF Core projects'), 'No project references Microsoft.EntityFrameworkCore. Pick the project with the DbContext above if it gets EF through another project.')]

    const actions = h(
      'div',
      { class: 'subbar' },
      field({ value: F.name, set: (v) => (F.name = v), placeholder: 'New migration name', focus: 'efname', width: '160px', onEnter: () => addMigration() }),
      tb('plus', 'Add Migration', addMigration, { label: 'Add', disabled: busy || !F.name.trim() }),
      sep(),
      tb('database', 'Update the database to the latest migration', () => act('ef.update', {}, 'Database updated.'), { label: 'Update Database', disabled: busy }),
      confirmTb('ef-remove', 'trash', 'Remove the last migration (its files and snapshot)', 'Remove Last', () => act('ef.remove', {}, 'Last migration removed.'), {
        disabled: busy || !s.migrations.length
      }),
      confirmTb('ef-revert', 'restart', 'Revert every migration (dotnet ef database update 0)', 'Revert All', () => act('ef.update', { target: '0' }, 'All migrations reverted.'), {
        disabled: busy || !s.migrations.some((m) => m.applied)
      }),
      sep(),
      tb('format', 'Generate a SQL script of every migration and save it', () => script(), { label: 'Script…', disabled: busy || !s.migrations.length }),
      checkbox('Idempotent', F.idempotent, (v) => ((F.idempotent = v), ctx.redraw()), 'Scripts that check which migrations a database already has')
    )

    const applied = s.migrations.filter((m) => m.applied).length
    const pending = s.migrations.filter((m) => m.applied === false).length
    let body: Child
    if (!s.listedAt && !s.busy) body = empty('Read the migrations to see them here.', h('br'), tb('refresh', 'Read migrations', () => act('ef.refresh', {}), { label: 'Read migrations' }))
    else if (!s.migrations.length) body = empty(s.busy ? '' : 'No migrations yet. Add the first one above.')
    else
      body = h(
        'table',
        { class: 'grid' },
        h('colgroup', null, h('col', { style: { width: '26px' } }), h('col'), h('col', { style: { width: '130px' } }), h('col', { style: { width: '80px' } }), h('col', { style: { width: '30px' } })),
        h('thead', null, h('tr', null, h('th'), h('th', null, 'Migration'), h('th', null, 'Created'), h('th', null, 'Status'), h('th'))),
        h('tbody', null, s.migrations.map((m, i, all) => migrationRow(m, i, all)))
      )

    return [
      bar,
      actions,
      s.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), s.busy) : null,
      s.error ? h('div', { class: 'note err' }, s.error) : null,
      s.dbError ? h('div', { class: 'note warn', title: s.dbError }, ic('warning'), ' Could not reach the database, so applied and pending are unknown. ', s.dbError.split('\n')[0]) : null,
      s.listedAt
        ? h('div', { class: 'note' }, `${s.migrations.length} migration${s.migrations.length === 1 ? '' : 's'}`, s.dbError ? '' : ` · ${applied} applied · ${pending} pending`, ` · read ${relTime(s.listedAt)}`, s.tool?.version ? ` · dotnet-ef ${s.tool.version}` : '')
        : null,
      h('div', { class: 'body', dataset: { scroll: 'ef' } }, body)
    ]
  }
}

async function addMigration(): Promise<void> {
  const name = F.name.trim()
  if (!name) return
  await act('ef.add', { name }, `Migration ${name} added.`)
  if (!F.state?.error) {
    F.name = ''
    ctx.redraw()
  }
}
