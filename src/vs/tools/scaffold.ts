// 10. Scaffolding: a `dotnet new` template picker with each template's own options, and a
// References view for project-to-project references and solution membership.
import type { ProjectInfo, ScaffoldResult, TemplateDetails, TemplateInfo, TemplateOption } from '../../protocol'
import { SCAFFOLD_SOURCE } from '../../protocol'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { checkbox, confirmTb, empty, field, ic, kv, section, select, sep, tb } from '../ui'

type Kind = 'project' | 'item' | 'solution' | 'all'

const F = {
  view: 'new' as 'new' | 'refs',
  templates: null as TemplateInfo[] | null,
  listError: null as string | null,
  loading: false,
  search: '',
  kind: 'project' as Kind,
  sel: null as string | null,
  lang: null as string | null,
  details: null as TemplateDetails | null,
  detailsFor: '',
  values: {} as Record<string, string | boolean>,
  name: '',
  outDir: '',
  outDirTouched: false,
  sln: '',
  slnFolder: '',
  refBy: new Set<string>(),
  busy: null as string | null,
  error: null as string | null,
  result: null as ScaffoldResult | null,
  // References view
  project: '',
  addRef: '',
  folder: ''
}

const toPosix = (p: string) => p.replace(/\\/g, '/')
const rel = (abs: string): string => {
  const root = ctx.discovery()?.root
  if (!root) return abs
  const a = toPosix(abs)
  const r = toPosix(root).replace(/\/$/, '')
  return a.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? a.slice(r.length + 1) : a
}
const dirOf = (p: string) => toPosix(p).replace(/\/[^/]*$/, '')

/** Opens the New view for an item template inside a project's folder. */
export function newItemIn(project: ProjectInfo): void {
  F.view = 'new'
  F.kind = 'item'
  F.outDir = dirOf(project.relPath)
  F.outDirTouched = true
  F.result = null
}

/** Opens the New view for a project, added to this solution. */
export function newProjectIn(solutionId: string | null): void {
  F.view = 'new'
  F.kind = 'project'
  F.sln = solutionId ?? ''
  F.result = null
}

/** Opens the References view on a project. */
export function referencesOf(projectId: string): void {
  F.view = 'refs'
  F.project = projectId
  F.addRef = ''
}

async function loadTemplates(force = false): Promise<void> {
  F.loading = true
  ctx.redraw()
  const r = await ctx.call<{ templates: TemplateInfo[]; error: string | null }>('scaffold.templates', { force }, 120000)
  F.loading = false
  if (r) {
    F.templates = r.templates
    F.listError = r.error
  }
  ctx.redraw()
}

async function pick(t: TemplateInfo): Promise<void> {
  const short = t.shortNames[0]
  F.sel = short
  F.lang = t.defaultLanguage
  F.result = null
  F.error = null
  await loadDetails()
}

async function loadDetails(): Promise<void> {
  if (!F.sel) return
  const key = `${F.sel}|${F.lang ?? ''}`
  if (F.detailsFor === key && F.details) return
  F.details = null
  F.detailsFor = key
  ctx.redraw()
  const r = await ctx.tryCall<TemplateDetails>('scaffold.template', { shortName: F.sel, language: F.lang }, 60000)
  if (F.detailsFor !== key) return
  if (r.ok) {
    F.details = r.value
    F.values = {}
  } else F.error = r.error
  ctx.redraw()
}

function current(): TemplateInfo | undefined {
  return F.templates?.find((t) => t.shortNames[0] === F.sel)
}

function defaultOutDir(t: TemplateInfo | undefined): string {
  if (!t || t.type === 'solution') return ''
  const name = F.name.trim() || 'NewProject'
  if (t.type === 'item') return F.outDir
  // Next to the other projects when they share a folder such as src/.
  const dirs = ctx.projects().filter((p) => p.kind !== 'test').map((p) => dirOf(dirOf(p.relPath)))
  const common = dirs.length && dirs.every((d) => d === dirs[0]) && dirs[0] !== dirOf(ctx.projects()[0]?.relPath ?? '') ? dirs[0] : ''
  return common ? `${common}/${name}` : name
}

async function create(): Promise<void> {
  const t = current()
  if (!t || !F.details) return
  const name = F.name.trim()
  if (!name) return ctx.flash('Give it a name first.', 'warning')
  const outputDir = F.outDirTouched || t.type === 'item' ? F.outDir : defaultOutDir(t)
  F.busy = `Creating ${name} from ${F.details.title}…`
  F.error = null
  F.result = null
  ctx.redraw()
  const r = await ctx.tryCall<ScaffoldResult>(
    'scaffold.create',
    {
      shortName: F.sel,
      name,
      outputDir,
      language: t.languages.length > 1 ? F.lang : null,
      options: F.values,
      solutionId: t.type === 'project' && F.sln ? F.sln : null,
      solutionFolder: t.type === 'project' && F.sln ? F.slnFolder : null,
      referencedBy: t.type === 'project' ? [...F.refBy] : []
    },
    300000
  )
  F.busy = null
  if (r.ok) {
    F.result = r.value
    ctx.flash(`${name} created.`, 'check')
    await ctx.refresh(true)
  } else F.error = r.error
  ctx.redraw()
}

function optionControl(o: TemplateOption): Child {
  const v = F.values[o.name]
  if (o.type === 'bool') {
    const on = v === undefined ? (o.default ?? 'false').toLowerCase() === 'true' : v === true
    return checkbox(o.name, on, (x) => ((F.values[o.name] = x), ctx.redraw()), o.description)
  }
  if (o.type === 'choice' && o.choices.length)
    return [
      h('span', { class: 'label', title: o.description }, `${o.name}:`),
      select({
        value: typeof v === 'string' ? v : o.default ?? o.choices[0].value,
        options: o.choices.map((c) => ({ value: c.value, label: c.description ? `${c.value} (${c.description})` : c.value })),
        onChange: (x) => ((F.values[o.name] = x), ctx.redraw()),
        title: o.description,
        width: '260px'
      })
    ]
  return [
    h('span', { class: 'label', title: o.description }, `${o.name}:`),
    field({ value: typeof v === 'string' ? v : '', set: (x) => (F.values[o.name] = x), placeholder: o.default ?? '', focus: `opt-${o.name}`, width: '180px' })
  ]
}

function newView(): Child[] {
  const list = F.templates ?? []
  const q = F.search.trim().toLowerCase()
  const shown = list.filter(
    (t) =>
      (F.kind === 'all' || t.type === F.kind) &&
      (!q || t.name.toLowerCase().includes(q) || t.shortNames.some((s) => s.includes(q)) || t.tags.some((g) => g.toLowerCase().includes(q)))
  )
  const bar = h(
    'div',
    { class: 'subbar' },
    field({ value: F.search, set: (v) => (F.search = v), placeholder: 'Search templates', focus: 'tplsearch', width: '170px', redraw: true }),
    select({
      value: F.kind,
      options: [
        { value: 'project', label: 'Projects' },
        { value: 'item', label: 'Items' },
        { value: 'solution', label: 'Solutions' },
        { value: 'all', label: 'All templates' }
      ],
      onChange: (v) => ((F.kind = v as Kind), ctx.redraw())
    }),
    tb('refresh', 'List the installed templates again', () => loadTemplates(true), { disabled: F.loading }),
    tb('output-pane', 'Show the dotnet new output', () => ctx.showOutput(SCAFFOLD_SOURCE))
  )
  const table = h(
    'table',
    { class: 'grid' },
    h('colgroup', null, h('col'), h('col', { style: { width: '150px' } }), h('col', { style: { width: '80px' } })),
    h('thead', null, h('tr', null, h('th', null, 'Template'), h('th', null, 'Short name'), h('th', null, 'Language'))),
    h(
      'tbody',
      null,
      shown.map((t) =>
        h(
          'tr',
          { class: F.sel === t.shortNames[0] ? 'sel' : '', title: `${t.name}\n${t.tags.join(' / ')}`, onClick: () => void pick(t) },
          h('td', null, t.name),
          h('td', { class: 'mono muted' }, t.shortNames.join(', ')),
          h('td', { class: 'muted' }, t.languages.join(', '))
        )
      )
    )
  )
  const body = !F.templates
    ? empty(F.loading ? 'Reading the installed templates (dotnet new list)…' : '')
    : F.listError
      ? h('div', { class: 'note err' }, F.listError)
      : shown.length
        ? table
        : empty('No template matches.')
  return [bar, h('div', { class: 'split' }, h('div', { class: 'body', dataset: { scroll: 'tpl' } }, body), details())]
}

function details(): Child {
  const t = current()
  if (!t) return null
  const d = F.details
  const isProject = t.type === 'project'
  const slns = ctx.discovery()?.solutions ?? []
  const out = F.outDirTouched || t.type === 'item' ? F.outDir : defaultOutDir(t)
  return h(
    'div',
    { class: 'details' },
    h(
      'div',
      { class: 'head' },
      ic(t.type === 'item' ? 'new-item' : t.type === 'solution' ? 'solution' : 'framework'),
      h('span', { class: 'name' }, d?.title ?? t.name),
      h('span', { class: 'tag' }, t.type),
      tb('new-item', 'Create it', create, { label: 'Create', disabled: !!F.busy || !d || !F.name.trim() })
    ),
    d?.description ? h('div', { class: 'note' }, d.description) : null,
    F.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), F.busy) : null,
    F.error ? h('div', { class: 'note err' }, F.error) : null,
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Name:'),
      field({ value: F.name, set: (v) => (F.name = v), placeholder: isProject ? 'Contoso.Orders' : t.type === 'item' ? 'OrdersController' : 'MySolution', focus: 'tplname', width: '180px', onEnter: create, redraw: true }),
      t.languages.length > 1
        ? [
            h('span', { class: 'label' }, 'Language:'),
            select({ value: F.lang ?? t.defaultLanguage ?? '', options: t.languages.map((l) => ({ value: l, label: l })), onChange: (v) => ((F.lang = v), void loadDetails()) })
          ]
        : null,
      t.type !== 'solution'
        ? [
            h('span', { class: 'label' }, 'Folder:'),
            field({ value: out, set: (v) => ((F.outDir = v), (F.outDirTouched = true)), placeholder: '(workspace root)', focus: 'tplout', width: '200px' })
          ]
        : null
    ),
    isProject
      ? h(
          'div',
          { class: 'form-row' },
          h('span', { class: 'label' }, 'Add to solution:'),
          select({ value: F.sln, options: [{ value: '', label: '(none)' }, ...slns.map((s) => ({ value: s.id, label: s.name }))], onChange: (v) => ((F.sln = v), ctx.redraw()) }),
          F.sln ? [h('span', { class: 'label' }, 'Solution folder:'), field({ value: F.slnFolder, set: (v) => (F.slnFolder = v), placeholder: 'src', focus: 'tplslnf', width: '100px' })] : null
        )
      : null,
    isProject && ctx.projects().length
      ? h(
          'div',
          { class: 'form-row' },
          h('span', { class: 'label' }, 'Referenced by:'),
          ctx.projects().map((p) =>
            checkbox(p.name, F.refBy.has(p.id), (x) => {
              if (x) F.refBy.add(p.id)
              else F.refBy.delete(p.id)
              ctx.redraw()
            })
          )
        )
      : null,
    d ? (d.options.length ? d.options.map((o) => h('div', { class: 'form-row' }, optionControl(o), o.type !== 'bool' ? h('span', { class: 'muted', title: o.description }, o.description.slice(0, 90)) : null)) : h('div', { class: 'note' }, 'This template has no options.')) : h('div', { class: 'note' }, 'Reading the template options…'),
    F.result
      ? h(
          'div',
          { class: 'note' },
          ic('check'),
          ` Created in ${rel(F.result.output) || '.'}: `,
          [...F.result.projects, ...F.result.files].slice(0, 12).map((f) =>
            h('a', { href: '#', class: 'file-link', onClick: (e: MouseEvent) => (e.preventDefault(), void ctx.openFile(f)) }, rel(f), ' ')
          ),
          F.result.steps.length ? h('div', null, F.result.steps.join(' ')) : null
        )
      : null
  )
}

function refsView(): Child[] {
  const projects = ctx.projects()
  const p = projects.find((x) => x.id === F.project) ?? projects[0]
  const bar = h(
    'div',
    { class: 'subbar' },
    h('span', { class: 'label' }, 'Project:'),
    select({ value: p?.id ?? '', options: projects.map((x) => ({ value: x.id, label: x.name })), onChange: (v) => ((F.project = v), (F.addRef = ''), ctx.redraw()), disabled: !projects.length }),
    tb('output-pane', 'Show the dotnet output', () => ctx.showOutput(SCAFFOLD_SOURCE))
  )
  if (!p) return [bar, empty('No projects in this workspace. Create one from the New view.')]
  const byId = (id: string) => projects.find((x) => x.id.toLowerCase() === id.toLowerCase())
  const others = projects.filter((x) => x.id !== p.id && !p.projectReferences.some((r) => r.toLowerCase() === x.id.toLowerCase()))
  const add = h(
    'div',
    { class: 'form-row' },
    h('span', { class: 'label' }, 'Add reference to:'),
    select({ value: F.addRef, options: [{ value: '', label: '(pick a project)' }, ...others.map((x) => ({ value: x.id, label: x.name }))], onChange: (v) => ((F.addRef = v), ctx.redraw()), disabled: !!F.busy }),
    tb('reference', 'dotnet add reference', () => refAct('scaffold.referenceAdd', { projectId: p.id, referenceIds: [F.addRef] }, 'Reference added.'), { label: 'Add', disabled: !F.addRef || !!F.busy })
  )
  const refs = h(
    'table',
    { class: 'grid' },
    h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '160px' } }), h('col'), h('col', { style: { width: '30px' } })),
    h('thead', null, h('tr', null, h('th'), h('th', null, 'Project'), h('th', null, 'Path'), h('th'))),
    h(
      'tbody',
      null,
      p.projectReferences.map((r) => {
        const target = byId(r)
        return h(
          'tr',
          { title: r, onDblclick: () => void ctx.openFile(r) },
          h('td', { class: 'ic-cell' }, target ? ic('reference') : ic('warning')),
          h('td', null, target?.name ?? r.split(/[\\/]/).pop()?.replace(/\.\w+proj$/, '') ?? r),
          h('td', { class: 'muted' }, target ? target.relPath : `${rel(r)} (not found)`),
          h('td', { class: 'actions-cell' }, h('span', { class: 'row-actions' }, confirmTb(`ref-${r}`, 'trash', `Remove the reference to ${target?.name ?? r}`, '', () => refAct('scaffold.referenceRemove', { projectId: p.id, referenceId: r }, 'Reference removed.'))))
        )
      })
    )
  )
  const slns = ctx.discovery()?.solutions ?? []
  const membership = slns.map((s) => {
    const inIt = s.projectIds.includes(p.id)
    return h(
      'div',
      { class: 'form-row' },
      ic('solution'),
      h('span', null, s.name),
      inIt ? h('span', { class: 'tag green' }, s.folders[p.id] ? `in ${s.folders[p.id]}` : 'included') : h('span', { class: 'tag' }, 'not included'),
      inIt
        ? confirmTb(`sln-rm-${s.id}`, 'trash', `Remove ${p.name} from ${s.name}`, 'Remove', () => solAct('scaffold.solutionRemove', { solutionId: s.id, projectId: p.id }, `Removed from ${s.name}.`), { disabled: !!F.busy })
        : [
            field({ value: F.folder, set: (v) => (F.folder = v), placeholder: 'solution folder', focus: `slnf-${s.id}`, width: '110px' }),
            tb('plus', `dotnet sln add`, () => solAct('scaffold.solutionAdd', { solutionId: s.id, projectId: p.id, folder: F.folder }, `Added to ${s.name}.`), { label: 'Add', disabled: !!F.busy })
          ]
    )
  })
  return [
    bar,
    F.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), F.busy) : null,
    F.error ? h('div', { class: 'note err' }, F.error) : null,
    h(
      'div',
      { class: 'body', dataset: { scroll: 'refs' } },
      section('Project references'),
      p.projectReferences.length ? refs : h('div', { class: 'note' }, `${p.name} references no other project.`),
      add,
      section('Solutions'),
      slns.length ? membership : h('div', { class: 'note' }, 'No solution file. Create one from the New view (template "Solution File").'),
      section('Project'),
      kv([
        ['Path', p.relPath],
        ['Kind', p.kind],
        ['Frameworks', p.targetFrameworks.join(', ') || '—'],
        ['Referenced by', projects.filter((x) => x.projectReferences.some((r) => r.toLowerCase() === p.id.toLowerCase())).map((x) => x.name).join(', ') || '—']
      ])
    )
  ]
}

async function refAct(name: string, input: Record<string, unknown>, done: string): Promise<void> {
  F.busy = 'Updating references…'
  F.error = null
  ctx.redraw()
  const r = await ctx.tryCall<{ project: ProjectInfo }>(name, input, 120000)
  F.busy = null
  if (r.ok) {
    ctx.replaceProject(r.value.project)
    F.addRef = ''
    ctx.flash(done, 'check')
  } else F.error = r.error
  ctx.redraw()
}

async function solAct(name: string, input: Record<string, unknown>, done: string): Promise<void> {
  F.busy = 'Updating the solution…'
  F.error = null
  ctx.redraw()
  const r = await ctx.tryCall<{ ok: boolean }>(name, input, 120000)
  F.busy = null
  if (r.ok) {
    await ctx.refresh(true)
    ctx.flash(done, 'check')
  } else F.error = r.error
  ctx.redraw()
}

export const scaffoldTool: ToolModule = {
  id: 'scaffold',
  label: 'Scaffold',
  title: 'New Project, Item and References',
  icon: 'new-item',
  onShow() {
    if (!F.templates && !F.loading) void loadTemplates()
  },
  onRoot() {
    F.result = null
    F.sln = ''
    F.refBy.clear()
    F.project = ''
  },
  render() {
    const tabs = h(
      'div',
      { class: 'subbar' },
      tb('new-item', 'New project, item or solution from a dotnet new template', () => ((F.view = 'new'), ctx.redraw()), { label: 'New', on: F.view === 'new' }),
      tb('reference', 'Project references and solution membership', () => ((F.view = 'refs'), ctx.redraw()), { label: 'References', on: F.view === 'refs' }),
      sep()
    )
    return [tabs, ...(F.view === 'new' ? newView() : refsView())]
  }
}
