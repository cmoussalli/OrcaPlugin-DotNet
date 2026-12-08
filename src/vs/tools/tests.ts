// 6. Test Explorer: tests by project, namespace and class; run all, a project, a class, one test
// or the failed ones; pass/fail with durations, failure details with a jump to the assertion,
// and coverlet coverage per assembly.
import type { SendResult, TestCase, TestOutcome, TestRunRecord, TestState } from '../../protocol'
import { TEST_SOURCE } from '../../protocol'
import { ctx, type MenuItem, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { duration } from '../format'
import { checkbox, empty, field, ic, meter, pct, section, sep, tb } from '../ui'

type Filter = 'all' | 'failed' | 'passed' | 'skipped' | 'notrun'

const T = {
  state: null as TestState | null,
  loading: false,
  autoDiscovered: new Set<string>(),
  sel: null as string | null,
  collapsed: new Set<string>(),
  filter: 'all' as Filter,
  search: ''
}

const OUTCOME_ICON: Record<TestOutcome, string> = { passed: 'pass', failed: 'error', skipped: 'skip', notrun: 'notrun', running: 'running' }
const OUTCOME_LABEL: Record<TestOutcome, string> = { passed: 'Passed', failed: 'Failed', skipped: 'Skipped', notrun: 'Not run', running: 'Running' }

const outcomeIcon = (o: TestOutcome) => ic(OUTCOME_ICON[o], o === 'running' ? 'spin' : '')

export function setTestState(state: TestState): void {
  const root = ctx.discovery()?.root
  if (root && state.root && root.toLowerCase() !== state.root.toLowerCase()) return
  const before = T.state?.run
  T.state = state
  if (before && !state.run) {
    const done = state.history[0]
    if (done) ctx.flash(summary(done), done.status === 'passed' ? 'pass' : done.status === 'failed' ? 'error' : 'info', 8000)
  }
  ctx.redraw()
}

function summary(r: TestRunRecord): string {
  if (r.status === 'error') return `Test run failed: ${r.error ?? 'see the Tests output'}`
  if (r.status === 'cancelled') return 'Test run cancelled.'
  return `${r.scope}: ${r.passed} passed, ${r.failed} failed${r.skipped ? `, ${r.skipped} skipped` : ''} (${duration(r.durationMs)})`
}

async function load(): Promise<void> {
  T.loading = true
  const s = await ctx.call<TestState>('tests.get', {})
  T.loading = false
  if (s) {
    setTestState(s)
    // Opening Test Explorer lists the tests once per workspace, as Visual Studio does after a build.
    const root = s.root ?? ''
    if (s.projects.length && !s.tests.length && !s.discovering && !s.run && !T.autoDiscovered.has(root)) {
      T.autoDiscovered.add(root)
      void discover()
    }
  }
}

async function discover(): Promise<void> {
  const s = await ctx.call<TestState>('tests.discover', {}, 300000)
  if (s) setTestState(s)
}

async function run(input: { projectIds?: string[]; keys?: string[]; failedOnly?: boolean }): Promise<void> {
  const r = await ctx.call<TestRunRecord>('tests.run', input, 60000)
  if (r) ctx.flash(`Running ${r.scope}…`, 'flask')
}

async function sendToAgent(keys?: string[]): Promise<void> {
  const r = await ctx.call<SendResult>('tests.sendToAgent', { keys })
  if (r) r.sent ? ctx.flash(`Failures sent to ${r.agent}. Review them in its terminal.`, 'agent') : ctx.banner(r.reason ?? 'No agent found.', 'warning')
}

// ------------------------------------------------------------------ tree

type Node = {
  key: string
  depth: number
  label: string
  kind: 'project' | 'namespace' | 'class' | 'test'
  tests: TestCase[]
  test?: TestCase
  projectId: string
  open: boolean
}

function split(fullName: string): { ns: string; cls: string; method: string } {
  const paren = fullName.indexOf('(')
  const base = paren > 0 ? fullName.slice(0, paren) : fullName
  const args = paren > 0 ? fullName.slice(paren) : ''
  const parts = base.split('.')
  const method = parts.pop() ?? base
  const cls = parts.pop() ?? ''
  return { ns: parts.join('.'), cls, method: method + args }
}

function aggregate(tests: TestCase[]): TestOutcome {
  if (tests.some((t) => t.outcome === 'running')) return 'running'
  if (tests.some((t) => t.outcome === 'failed')) return 'failed'
  if (tests.some((t) => t.outcome === 'notrun')) return 'notrun'
  if (tests.length && tests.every((t) => t.outcome === 'skipped')) return 'skipped'
  return tests.length ? 'passed' : 'notrun'
}

function visibleTest(t: TestCase): boolean {
  if (T.filter !== 'all' && t.outcome !== T.filter && !(T.filter === 'notrun' && t.outcome === 'running')) return false
  const q = T.search.trim().toLowerCase()
  return !q || t.fullName.toLowerCase().includes(q)
}

function nodes(state: TestState): Node[] {
  const out: Node[] = []
  const searching = !!T.search.trim()
  const isOpen = (key: string) => searching || !T.collapsed.has(key)
  for (const p of state.projects) {
    const tests = state.tests.filter((t) => t.projectId === p.projectId)
    const shown = tests.filter(visibleTest)
    if (T.filter !== 'all' && !shown.length) continue
    const pKey = `p:${p.projectId}`
    out.push({ key: pKey, depth: 0, label: p.projectName, kind: 'project', tests, projectId: p.projectId, open: isOpen(pKey) })
    if (!isOpen(pKey)) continue
    const byNs = new Map<string, Map<string, TestCase[]>>()
    for (const t of shown) {
      const { ns, cls } = split(t.fullName)
      const classes = byNs.get(ns) ?? new Map<string, TestCase[]>()
      classes.set(cls, [...(classes.get(cls) ?? []), t])
      byNs.set(ns, classes)
    }
    for (const [ns, classes] of [...byNs].sort(([a], [b]) => a.localeCompare(b))) {
      const nsKey = `n:${p.projectId}:${ns}`
      const nsTests = [...classes.values()].flat()
      const nsDepth = ns ? 1 : 0
      if (ns) {
        out.push({ key: nsKey, depth: 1, label: ns, kind: 'namespace', tests: nsTests, projectId: p.projectId, open: isOpen(nsKey) })
        if (!isOpen(nsKey)) continue
      }
      for (const [cls, list] of [...classes].sort(([a], [b]) => a.localeCompare(b))) {
        const cKey = `c:${p.projectId}:${ns}.${cls}`
        out.push({ key: cKey, depth: nsDepth + 1, label: cls, kind: 'class', tests: list, projectId: p.projectId, open: isOpen(cKey) })
        if (!isOpen(cKey)) continue
        for (const t of [...list].sort((a, b) => a.fullName.localeCompare(b.fullName)))
          out.push({ key: t.key, depth: nsDepth + 2, label: split(t.fullName).method, kind: 'test', tests: [t], test: t, projectId: p.projectId, open: false })
      }
    }
  }
  return out
}

function runNode(n: Node): Promise<void> {
  if (n.kind === 'project') return run({ projectIds: [n.projectId] })
  return run({ keys: n.tests.map((t) => t.key) })
}

function nodeMenu(n: Node): MenuItem[] {
  const busy = !!T.state?.run
  const failed = n.tests.filter((t) => t.outcome === 'failed')
  const items: MenuItem[] = [
    { label: n.kind === 'test' ? 'Run' : `Run ${n.tests.length} Test${n.tests.length === 1 ? '' : 's'}`, icon: 'play', disabled: busy, action: () => runNode(n) }
  ]
  if (failed.length && n.kind !== 'test') items.push({ label: `Run ${failed.length} Failed`, icon: 'restart', disabled: busy, action: () => run({ keys: failed.map((t) => t.key) }) })
  if (n.test?.location) items.push({ label: 'Go to Failure', icon: 'go-to', action: () => ctx.openFile(n.test!.location!.file) })
  if (failed.length) items.push({ label: 'Send Failures to Agent', icon: 'agent', action: () => sendToAgent(failed.map((t) => t.key)) })
  items.push('sep', { label: 'View Test Output', icon: 'output-pane', action: () => ctx.showOutput(TEST_SOURCE) })
  return items
}

function rowFor(n: Node): HTMLElement {
  const outcome = n.test ? n.test.outcome : aggregate(n.tests)
  const passed = n.tests.filter((t) => t.outcome === 'passed').length
  const failed = n.tests.filter((t) => t.outcome === 'failed').length
  const total = n.tests.reduce((ms, t) => ms + (t.durationMs ?? 0), 0)
  const hasDuration = n.tests.some((t) => t.durationMs !== null)
  return h(
    'div',
    {
      class: `row ${T.sel === n.key ? 'sel' : ''} ${outcome === 'failed' && n.kind === 'test' ? 'failed' : ''}`,
      role: 'treeitem',
      style: { paddingLeft: `${4 + n.depth * 14}px` },
      title: n.test ? n.test.fullName : `${n.label}: ${n.tests.length} test${n.tests.length === 1 ? '' : 's'}`,
      onClick: () => ((T.sel = n.key), ctx.redraw()),
      onDblclick: () => {
        if (n.kind !== 'test') return toggle(n.key)
        if (n.test?.outcome === 'failed' && n.test.location) void ctx.openFile(n.test.location.file)
        else void runNode(n)
      },
      onContextmenu: (e: MouseEvent) => {
        e.preventDefault()
        T.sel = n.key
        ctx.redraw()
        ctx.openMenu(e.clientX, e.clientY, nodeMenu(n))
      }
    },
    h(
      'span',
      { class: 'twisty', onClick: (e: MouseEvent) => n.kind !== 'test' && (e.stopPropagation(), toggle(n.key)) },
      n.kind !== 'test' ? ic(n.open ? 'chevron-down' : 'chevron-right') : null
    ),
    outcomeIcon(outcome),
    n.kind === 'project' ? ic('flask') : null,
    h('span', { class: 'label' }, n.label),
    n.kind !== 'test'
      ? h('span', { class: 'count-group' }, `${n.tests.length}`, passed ? h('span', { style: { color: 'var(--c-green)' } }, `✓${passed}`) : null, failed ? h('span', { style: { color: 'var(--c-red)' } }, `✗${failed}`) : null)
      : null,
    h('span', { class: 'fill' }),
    h('span', { class: 'actions' }, tb('play', 'Run', () => runNode(n), { disabled: !!T.state?.run })),
    h('span', { class: 'dur' }, hasDuration ? duration(total) : '')
  )
}

function toggle(key: string): void {
  T.collapsed.has(key) ? T.collapsed.delete(key) : T.collapsed.add(key)
  ctx.redraw()
}

function details(state: TestState): Child {
  const test = state.tests.find((t) => t.key === T.sel)
  if (!test) return null
  const loc = test.location
  return h(
    'div',
    { class: 'details' },
    h(
      'div',
      { class: 'head' },
      outcomeIcon(test.outcome),
      h('span', { class: 'name', title: test.fullName }, test.fullName),
      h('span', { class: 'muted' }, `${OUTCOME_LABEL[test.outcome]}${test.durationMs !== null ? ` · ${duration(test.durationMs)}` : ''}`),
      sep(),
      tb('play', 'Run this test', () => run({ keys: [test.key] }), { disabled: !!state.run }),
      loc ? tb('go-to', `Go to ${loc.file}:${loc.line}`, () => ctx.openFile(loc.file), { label: `${loc.file.split(/[\\/]/).pop()}:${loc.line}` }) : null,
      test.outcome === 'failed' ? tb('agent', 'Send this failure to the agent', () => sendToAgent([test.key]), { label: 'Send to agent' }) : null
    ),
    test.message ? h('pre', { class: `block ${test.outcome === 'failed' ? 'err' : ''}` }, test.message) : null,
    test.stackTrace ? h('pre', { class: 'block muted' }, test.stackTrace) : null,
    test.stdout ? [section('Standard output'), h('pre', { class: 'block' }, test.stdout)] : null,
    !test.message && !test.stackTrace && !test.stdout ? h('div', { class: 'note' }, test.outcome === 'notrun' ? 'Not run yet. Double-click to run it.' : 'No output.') : null
  )
}

function coverage(state: TestState): Child[] {
  const c = state.coverage
  if (!c) return []
  return [
    section(`Code coverage · ${pct(c.lineRate)} of lines`, h('span', { class: 'muted' }, `${c.linesCovered}/${c.linesValid}`)),
    h(
      'table',
      { class: 'grid' },
      h('colgroup', null, h('col'), h('col', { style: { width: '150px' } }), h('col', { style: { width: '80px' } }), h('col', { style: { width: '90px' } })),
      h('thead', null, h('tr', null, h('th', null, 'Assembly'), h('th', null, 'Lines'), h('th', { class: 'num' }, 'Branches'), h('th', { class: 'num' }, 'Covered'))),
      h(
        'tbody',
        null,
        c.packages.map((p) =>
          h(
            'tr',
            null,
            h('td', null, p.name),
            h('td', null, meter(p.lineRate), pct(p.lineRate)),
            h('td', { class: 'num muted' }, pct(p.branchRate)),
            h('td', { class: 'num muted' }, `${p.linesCovered}/${p.linesValid}`)
          )
        )
      )
    )
  ]
}

function counts(state: TestState): Record<Filter, number> {
  const c: Record<Filter, number> = { all: state.tests.length, failed: 0, passed: 0, skipped: 0, notrun: 0 }
  for (const t of state.tests) c[t.outcome === 'running' ? 'notrun' : t.outcome]++
  return c
}

export const testsTool: ToolModule = {
  id: 'tests',
  label: 'Tests',
  title: 'Test Explorer',
  icon: 'flask',
  badge() {
    const s = T.state
    if (!s) return null
    if (s.run) return { count: s.tests.filter((t) => t.outcome === 'running').length || 1, tone: 'blue' }
    const failed = s.tests.filter((t) => t.outcome === 'failed').length
    return failed ? { count: failed, tone: 'red' } : null
  },
  onShow() {
    if (!T.loading) void load()
  },
  onRoot() {
    T.state = null
    T.sel = null
  },
  render() {
    const s = T.state
    const prefs = ctx.prefs()
    const busy = !!s?.run
    const c = s ? counts(s) : null
    const selNode = s ? nodes(s).find((n) => n.key === T.sel) : undefined
    const last = s?.history[0]
    const filterBtn = (f: Filter, iconName: string, title: string) =>
      tb(iconName, title, () => ((T.filter = T.filter === f ? 'all' : f), ctx.redraw()), { label: String(c?.[f] ?? 0), on: T.filter === f, cls: 'filter-btn' })
    const bar = h(
      'div',
      { class: 'subbar' },
      tb('play', 'Run All Tests', () => run({}), { disabled: busy || !s?.projects.length, label: 'Run All' }),
      tb('play-outline', 'Run the selected tests', () => selNode && runNode(selNode), { disabled: busy || !selNode }),
      tb('restart', 'Run Failed Tests', () => run({ failedOnly: true }), { disabled: busy || !c?.failed }),
      busy ? tb('stop', 'Cancel the test run', () => ctx.call('tests.cancel', {})) : null,
      sep(),
      tb('refresh', 'Discover tests (builds the test projects)', discover, { disabled: busy || !!s?.discovering }),
      checkbox('Coverage', !!prefs?.coverage, (v) => ctx.setPrefs({ coverage: v }), 'Collect code coverage with coverlet (XPlat Code Coverage)'),
      sep(),
      filterBtn('passed', 'pass', 'Show passed tests'),
      filterBtn('failed', 'error', 'Show failed tests'),
      filterBtn('skipped', 'skip', 'Show skipped tests'),
      filterBtn('notrun', 'notrun', 'Show tests not run'),
      field({ value: T.search, set: (v) => (T.search = v), placeholder: 'Search Test Explorer', focus: 'tsearch', cls: 'search', redraw: true }),
      c?.failed ? tb('agent', 'Send all failures to the agent', () => sendToAgent(), { label: 'Send to agent' }) : null,
      tb('output-pane', 'Show the test output', () => ctx.showOutput(TEST_SOURCE))
    )
    const status = s?.run
      ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), `Running ${s.run.scope}… ${s.run.passed + s.run.failed + s.run.skipped ? `${s.run.passed} passed, ${s.run.failed} failed so far` : ''}`)
      : s?.discovering
        ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), 'Discovering tests (building the test projects)…')
        : last
          ? h('div', { class: `note ${last.status === 'failed' || last.status === 'error' ? 'err' : ''}` }, `Last run: ${summary(last)} · ${new Date(last.startedAt).toLocaleTimeString()}`)
          : null
    const problems = (s?.projects ?? []).filter((p) => p.error)
    let body: Child
    if (!s) body = empty(T.loading ? 'Loading tests…' : '')
    else if (!s.projects.length) body = empty(h('div', { class: 'big' }, 'No test projects'), 'Projects that reference xunit, NUnit, MSTest or Microsoft.NET.Test.Sdk show up here.')
    else if (!s.tests.length)
      body = empty(s.discovering ? 'Building the test projects to list their tests…' : 'No tests listed yet.', h('br'), !s.discovering ? tb('refresh', 'Discover tests', discover, { label: 'Discover tests' }) : null)
    else {
      const list = nodes(s)
      body = list.length ? h('div', { class: 'tree ttree', role: 'tree' }, list.map(rowFor)) : empty('No tests match.')
    }
    return [
      bar,
      status,
      problems.length ? h('div', { class: 'note err' }, problems.map((p) => `${p.projectName}: ${p.error}`).join('\n')) : null,
      h('div', { class: 'split' }, h('div', { class: 'body', dataset: { scroll: 'tests' } }, body, s ? coverage(s) : null), s ? details(s) : null)
    ]
  }
}
