// 13. Orca integration: the repository's worktrees with their port slots, running a project in
// another worktree side by side, and the agent bridge (status file, build-and-test, failures).
import type { AgentReport, RunInfo, SendResult, WorktreeInfo, WorktreesState } from '../../protocol'
import { LIVE_STATUSES } from '../../protocol'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { checkbox, empty, field, ic, kv, section, select, sep, tb } from '../ui'

const F = {
  state: null as WorktreesState | null,
  report: null as AgentReport | null,
  loading: false,
  pick: '',
  step: '',
  agentBusy: null as string | null,
  agentMessage: null as { ok: boolean; text: string } | null,
  bridge: null as BridgeState | null
}

type BridgeState = { allowed: boolean; enabled: boolean }

async function load(): Promise<void> {
  F.loading = true
  ctx.redraw()
  const [s, r, b] = await Promise.all([
    ctx.call<WorktreesState>('worktrees.get', {}, 30000),
    ctx.tryCall<AgentReport>('agent.report', {}, 30000),
    ctx.tryCall<BridgeState>('agent.bridge', {}, 30000)
  ])
  F.loading = false
  if (s) F.state = s
  if (r.ok) F.report = r.value
  if (b.ok) F.bridge = b.value
  ctx.redraw()
}

/** The person's explicit opt-in (or opt-out) for the agent bridge in the focused worktree. */
async function setBridge(enable: boolean): Promise<void> {
  const b = await ctx.tryCall<BridgeState>('agent.bridge', { enable }, 30000)
  if (b.ok) {
    F.bridge = b.value
    ctx.flash(enable ? 'Agent bridge on for this worktree.' : 'Agent bridge off for this worktree.', enable ? 'check' : 'info')
  } else ctx.flash(b.error, 'warning', 8000)
  ctx.redraw()
}

const sameRoot = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
const runsIn = (w: WorktreeInfo): RunInfo[] => (ctx.snap()?.runs ?? []).filter((r) => sameRoot(r.root, w.path) && LIVE_STATUSES.includes(r.status))

async function startIn(w: WorktreeInfo): Promise<void> {
  const relPath = F.pick || ctx.projects().find((p) => p.runnable)?.relPath
  if (!relPath) return
  ctx.flash(`Starting ${relPath.split('/').pop()} in ${w.name}${w.offset ? ` (ports +${w.offset})` : ''}…`, 'play')
  const run = await ctx.call<RunInfo>('worktrees.start', { workspaceId: w.workspaceId, relPath }, 120000)
  if (run) ctx.showOutput(run.projectId)
}

async function agentRun(action: 'build-test' | 'build' | 'test'): Promise<void> {
  F.agentBusy = action === 'build-test' ? 'Building and testing…' : action === 'build' ? 'Building…' : 'Testing…'
  F.agentMessage = null
  ctx.redraw()
  const r = await ctx.tryCall<AgentReport>('agent.run', { action }, 1800000)
  F.agentBusy = null
  if (r.ok) {
    F.report = r.value
    F.agentMessage = { ok: !!r.value.request?.ok, text: r.value.request?.message ?? '' }
  } else F.agentMessage = { ok: false, text: r.error }
  ctx.redraw()
}

async function sendReport(): Promise<void> {
  const r = await ctx.call<SendResult>('agent.sendReport', {}, 30000)
  if (!r) return
  if (r.sent) ctx.flash(`Sent the failures to ${r.agent}.`, 'send')
  else ctx.flash(r.reason ?? 'Not sent.', 'warning', 8000)
}

function runChip(r: RunInfo): Child {
  const url = r.urls[0]
  return h(
    'span',
    { class: `chip ${r.status}`, title: `${r.projectName}: ${r.status}${r.pid ? ` (pid ${r.pid})` : ''}${r.portOffset ? `, ports +${r.portOffset}` : ''}` },
    h('span', { class: 'dot' }),
    r.projectName,
    url
      ? [' ', h('a', { href: '#', onClick: (e: MouseEvent) => (e.preventDefault(), e.stopPropagation(), void ctx.openUrl(url)) }, `:${/:(\d+)/.exec(url.replace(/^\w+:\/\//, ''))?.[1] ?? ''}`)]
      : null,
    ' ',
    h('a', { href: '#', title: 'Stop', onClick: (e: MouseEvent) => (e.preventDefault(), e.stopPropagation(), void ctx.call('run.stop', { projectId: r.projectId })) }, '■')
  )
}

function reportView(r: AgentReport): Child {
  const rows: [string, Child][] = []
  if (r.build)
    rows.push([
      'Last build',
      h('span', { class: r.build.status === 'failed' ? 'err' : '' }, `${r.build.status} · ${r.build.errors} error(s), ${r.build.warnings} warning(s) · ${r.build.target}`)
    ])
  else rows.push(['Last build', '—'])
  if (r.tests) rows.push(['Last tests', h('span', { class: r.tests.failed ? 'err' : '' }, `${r.tests.status} · ${r.tests.passed} passed, ${r.tests.failed} failed, ${r.tests.skipped} skipped`)])
  else rows.push(['Last tests', '—'])
  rows.push(['Runs', r.runs.length ? r.runs.map((x) => `${x.project.split('/').pop()}: ${x.status}`).join(', ') : '—'])
  return kv(rows)
}

export const worktreesTool: ToolModule = {
  id: 'worktrees',
  label: 'Worktrees',
  title: 'Worktrees, Ports and Agents',
  icon: 'branch',
  onShow() {
    if (!F.loading) void load()
  },
  onRoot() {
    F.state = null
    F.report = null
    F.agentMessage = null
    F.bridge = null
  },
  render() {
    const s = F.state
    const prefs = ctx.prefs()
    const ports = ctx.snap()?.ports
    const root = ctx.discovery()?.root
    const runnable = ctx.projects().filter((p) => p.runnable)
    const bar = h(
      'div',
      { class: 'subbar' },
      tb('refresh', 'Read the worktrees again', load, { disabled: F.loading }),
      sep(),
      checkbox(
        'Own ports per worktree',
        !!prefs?.worktreePorts,
        (v) => ctx.setPrefs({ worktreePorts: v }).then(load),
        'Each worktree of a repository runs its apps on the launch profile ports plus slot × step, so parallel branches never collide'
      ),
      h('span', { class: 'label' }, 'step'),
      field({
        value: F.step || String(prefs?.portStep ?? 10),
        set: (v) => (F.step = v),
        focus: 'portstep',
        width: '48px',
        onEnter: async () => {
          const n = Number(F.step)
          if (Number.isFinite(n) && n > 0) await ctx.setPrefs({ portStep: n })
          F.step = ''
          await load()
        }
      }),
      ports ? h('span', { class: 'note' }, ports.offset ? `This worktree: slot ${ports.slot}, ports +${ports.offset}` : `This worktree: slot ${ports.slot}, launch profile ports`) : null
    )
    if (!s) return [bar, empty(F.loading ? 'Reading the worktrees…' : '')]

    const table = s.worktrees.length
      ? h(
          'table',
          { class: 'grid' },
          h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '150px' } }), h('col', { style: { width: '120px' } }), h('col', { style: { width: '70px' } }), h('col'), h('col', { style: { width: '90px' } })),
          h('thead', null, h('tr', null, h('th'), h('th', null, 'Worktree'), h('th', null, 'Branch'), h('th', null, 'Ports'), h('th', null, 'Running'), h('th'))),
          h(
            'tbody',
            null,
            s.worktrees.map((w) =>
              h(
                'tr',
                { class: w.current ? 'sel' : '', title: w.path },
                h('td', { class: 'ic-cell' }, ic(w.main ? 'folder' : 'branch')),
                h('td', null, w.current ? h('b', null, w.name) : w.name, w.main ? h('span', { class: 'muted' }, ' (main)') : null),
                h('td', { class: 'muted' }, w.branch ?? ''),
                h('td', { class: 'muted' }, w.offset ? `+${w.offset}` : '±0'),
                h('td', { class: 'wrap' }, runsIn(w).map(runChip)),
                h('td', { class: 'actions-cell' }, tb('play', `Run the picked project in ${w.name}`, () => startIn(w), { label: 'Run here', disabled: !runnable.length }))
              )
            )
          )
        )
      : h('div', { class: 'note' }, 'Orca lists no other worktree of this repository. Create one in Orca (or let an agent do it) to run branches side by side.')

    const r = F.report
    return [
      bar,
      h(
        'div',
        { class: 'body', dataset: { scroll: 'worktrees' } },
        section(
          `Worktrees${s.repository ? ` of ${s.repository}` : ''}`,
          h('span', { class: 'label' }, 'Project:'),
          select({
            value: F.pick || runnable[0]?.relPath || '',
            options: runnable.map((p) => ({ value: p.relPath, label: p.name })),
            onChange: (v) => ((F.pick = v), ctx.redraw()),
            disabled: !runnable.length
          })
        ),
        table,
        section('Agents'),
        h(
          'div',
          { class: 'note' },
          'With the agent bridge on, agents in this worktree read ',
          h('code', null, '.orcanet/status.json'),
          ' (runs, build errors, test failures) and ask Orca Dot Net to build, test, start or stop by writing ',
          h('code', null, '.orcanet/requests/<name>.json'),
          '; the answer lands in ',
          h('code', null, '.orcanet/results/'),
          '. Building and testing runs the repository\'s own MSBuild code, so switch it on only for repositories you trust. ',
          'Requests that Git tracks, or that were there before you switched it on, are never run. It is off until you switch it on, per worktree.'
        ),
        h(
          'div',
          { class: 'form-row' },
          checkbox(
            'Agent bridge in this worktree',
            !!F.bridge?.enabled,
            (v) => setBridge(v),
            'Keep .orcanet/status.json up to date here and run the build, test and run requests agents write to .orcanet/requests/'
          ),
          F.bridge && !F.bridge.allowed ? h('span', { class: 'note' }, 'Switching it on also turns on "Agent bridge" in Settings → Plugins → Orca Dot Net.') : null
        ),
        h(
          'div',
          { class: 'form-row' },
          tb('flask', 'Build the solution, then run the tests, as an agent request would', () => agentRun('build-test'), { label: 'Build & Test', disabled: !!F.agentBusy || !!ctx.snap()?.job }),
          tb('send', 'Type a summary of the failing build, tests and crashed runs into the agent', sendReport, { label: 'Send failures to agent' }),
          root && F.bridge?.enabled ? tb('go-to', 'Open .orcanet/status.json', () => ctx.openFile(`${root}${root.includes('\\') ? '\\' : '/'}.orcanet${root.includes('\\') ? '\\' : '/'}status.json`), { label: 'status.json' }) : null,
          root && F.bridge?.enabled ? tb('info', 'Open the agent instructions', () => ctx.openFile(`${root}${root.includes('\\') ? '\\' : '/'}.orcanet${root.includes('\\') ? '\\' : '/'}README.md`), { label: 'README' }) : null
        ),
        F.agentBusy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), F.agentBusy) : null,
        F.agentMessage ? h('div', { class: `note ${F.agentMessage.ok ? '' : 'err'}` }, ic(F.agentMessage.ok ? 'check' : 'error'), ' ', F.agentMessage.text) : null,
        r ? reportView(r) : null
      )
    ]
  }
}
