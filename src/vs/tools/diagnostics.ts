// 12. Diagnostics: pick a running app, watch live counters as small charts, and capture traces,
// dumps and GC heap dumps (saved in .orcanet/diagnostics, offered through Orca's save dialog).
import type { CounterSample, DiagArtifact, DiagState, DiagTarget, DiagTool } from '../../protocol'
import { DIAG_SOURCE, LIVE_STATUSES } from '../../protocol'
import { SERIES } from '../../lib/counters'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { confirmTb, empty, ic, relTime, section, select, sep, tb } from '../ui'

const F = {
  state: null as DiagState | null,
  targets: null as DiagTarget[] | null,
  pid: null as number | null,
  seconds: '10',
  profile: '',
  format: 'Speedscope',
  dumpType: 'Mini',
  loading: false,
  scanning: false,
  saving: null as string | null
}

export function setDiagState(state: DiagState): void {
  const root = ctx.discovery()?.root
  if (root && state.root && root.toLowerCase() !== state.root.toLowerCase()) return
  F.state = state
  ctx.redraw()
}

/** Opens the window on a project's running app. */
export function diagnose(projectId: string): void {
  const t = F.targets?.find((x) => x.projectId === projectId)
  if (t) F.pid = t.pid
  void scan(projectId)
}

async function load(): Promise<void> {
  F.loading = true
  const s = await ctx.call<DiagState>('diag.get', {}, 60000)
  F.loading = false
  if (s) setDiagState(s)
  void scan()
}

async function scan(preferProject?: string): Promise<void> {
  F.scanning = true
  ctx.redraw()
  const r = await ctx.call<{ targets: DiagTarget[] }>('diag.targets', {}, 60000)
  F.scanning = false
  if (r) {
    F.targets = r.targets
    const preferred = preferProject ? r.targets.find((t) => t.projectId === preferProject) : undefined
    if (preferred) F.pid = preferred.pid
    else if (!r.targets.some((t) => t.pid === F.pid)) F.pid = r.targets[0]?.pid ?? null
  }
  ctx.redraw()
}

async function act(name: string, input: Record<string, unknown>, done?: string): Promise<void> {
  const r = await ctx.tryCall<DiagState>(name, input, 900000)
  if (r.ok) {
    setDiagState(r.value)
    if (done && !r.value.error) ctx.flash(done, 'check')
  } else if (F.state) {
    F.state = { ...F.state, error: r.error, busy: null }
    ctx.redraw()
  } else ctx.banner(r.error)
}

function base64ToBytes(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

async function save(a: DiagArtifact): Promise<void> {
  F.saving = a.file
  ctx.redraw()
  const r = await ctx.tryCall<{ name: string; base64: string }>('diag.read', { file: a.file }, 120000)
  F.saving = null
  ctx.redraw()
  if (!r.ok) return ctx.banner(r.error, 'warning')
  if (await ctx.saveAs(base64ToBytes(r.value.base64), r.value.name)) ctx.flash(`${r.value.name} saved.`, 'check')
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    ctx.flash('Path copied.', 'copy')
  } catch {
    ctx.flash(text, 'info', 10000)
  }
}

const SVG = 'http://www.w3.org/2000/svg'

/** A sparkline of one series over the samples (0 at the bottom, the max seen at the top). */
function spark(samples: CounterSample[], key: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', 'spark')
  svg.setAttribute('viewBox', '0 0 100 30')
  svg.setAttribute('preserveAspectRatio', 'none')
  const values = samples.slice(-60).map((s) => s.values[key])
  const present = values.filter((v): v is number => typeof v === 'number')
  if (present.length < 2) return svg
  const max = Math.max(...present, 1e-9)
  const step = 100 / Math.max(1, values.length - 1)
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(29 - ((v ?? 0) / max) * 27).toFixed(1)}`)
  const area = document.createElementNS(SVG, 'polygon')
  area.setAttribute('points', `0,30 ${pts.join(' ')} 100,30`)
  area.setAttribute('class', 'area')
  const line = document.createElementNS(SVG, 'polyline')
  line.setAttribute('points', pts.join(' '))
  svg.append(area, line)
  return svg
}

const fmt = (v: number | undefined, unit: string): string => {
  if (v === undefined) return '—'
  const n = Number.isInteger(v) || Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2)
  return `${n}${unit ? ` ${unit}` : ''}`
}

const size = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
const KIND_LABEL: Record<DiagArtifact['kind'], string> = { trace: 'Trace', speedscope: 'Speedscope', chromium: 'Chromium trace', dump: 'Dump', gcdump: 'GC heap dump' }

function charts(s: DiagState): Child {
  const c = s.counters
  if (!c) return h('div', { class: 'note' }, 'Pick a running app and start live counters to chart CPU, memory, GC, thread pool and requests.')
  const last = c.samples.at(-1)?.values ?? {}
  const shown = SERIES.filter((x) => c.samples.some((smp) => smp.values[x.key] !== undefined))
  return [
    h(
      'div',
      { class: 'note' },
      `${c.name} (pid ${c.pid}) · `,
      c.status === 'starting' ? 'starting dotnet-counters… (the first values take a few seconds)' : c.status === 'running' ? `live · ${c.samples.length} samples` : c.status,
      c.error ? h('span', { class: 'err' }, ` ${c.error}`) : null
    ),
    shown.length
      ? h(
          'div',
          { class: 'charts' },
          shown.map((x) =>
            h('div', { class: 'chart-card', title: x.label }, h('div', { class: 'k' }, x.label), h('div', { class: 'v' }, fmt(last[x.key], x.unit)), spark(c.samples, x.key))
          )
        )
      : null
  ]
}

export const diagTool: ToolModule = {
  id: 'diag',
  label: 'Diagnostics',
  title: 'Diagnostics: counters, traces and dumps',
  icon: 'chart',
  badge() {
    return F.state?.counters?.status === 'running' ? { count: 1, tone: 'green' } : null
  },
  onShow() {
    if (!F.loading) void load()
  },
  onRoot() {
    F.state = null
    F.targets = null
    F.pid = null
  },
  render() {
    const s = F.state
    const targets = F.targets ?? []
    const target = targets.find((t) => t.pid === F.pid)
    const tools = s?.tools
    const has = (t: DiagTool) => !!tools?.[t]
    const busy = !!s?.busy
    const live = s?.counters && ['starting', 'running'].includes(s.counters.status)
    const running = ctx.snap()?.runs.filter((r) => LIVE_STATUSES.includes(r.status)).length ?? 0

    const bar = h(
      'div',
      { class: 'subbar' },
      h('span', { class: 'label' }, 'Process:'),
      select({
        value: F.pid ? String(F.pid) : '',
        options: targets.length
          ? targets.map((t) => ({ value: String(t.pid), label: `${t.name} (pid ${t.pid})${t.projectId ? '' : ' · not started by Orca Dot Net'}` }))
          : [{ value: '', label: F.scanning ? 'Looking for .NET apps…' : running ? 'No app process yet' : 'No running .NET app' }],
        onChange: (v) => ((F.pid = Number(v) || null), ctx.redraw()),
        width: '300px'
      }),
      tb('refresh', 'Look for running .NET apps again', () => scan(), { disabled: F.scanning }),
      sep(),
      live
        ? tb('stop', 'Stop the live counters', () => act('diag.countersStop', {}), { label: 'Stop counters' })
        : tb('chart', 'dotnet-counters: CPU, memory, GC, thread pool and requests, every second', () => act('diag.countersStart', { pid: F.pid }), {
            label: 'Live counters',
            disabled: !F.pid || !has('dotnet-counters')
          }),
      tb('output-pane', 'Show the diagnostics tools output', () => ctx.showOutput(DIAG_SOURCE))
    )
    if (!s) return [bar, empty(F.loading ? 'Checking for the diagnostics tools…' : '')]

    const missing = (['dotnet-counters', 'dotnet-trace', 'dotnet-dump', 'dotnet-gcdump'] as DiagTool[]).filter((t) => tools && !tools[t])
    const capture = h(
      'div',
      null,
      h(
        'div',
        { class: 'form-row' },
        ic('trace'),
        h('span', { class: 'label' }, 'Trace for'),
        select({ value: F.seconds, options: ['5', '10', '30', '60', '120'].map((x) => ({ value: x, label: `${x} s` })), onChange: (v) => ((F.seconds = v), ctx.redraw()) }),
        h('span', { class: 'label' }, 'profile'),
        select({
          value: F.profile,
          options: [{ value: '', label: '(default)' }, ...s.traceProfiles.map((p) => ({ value: p.name, label: p.name }))],
          onChange: (v) => ((F.profile = v), ctx.redraw()),
          title: s.traceProfiles.find((p) => p.name === F.profile)?.description ?? 'dotnet-trace default providers',
          width: '190px'
        }),
        select({
          value: F.format,
          options: [
            { value: 'NetTrace', label: '.nettrace only' },
            { value: 'Speedscope', label: '+ Speedscope' },
            { value: 'Chromium', label: '+ Chromium' }
          ],
          onChange: (v) => ((F.format = v), ctx.redraw())
        }),
        tb('trace', 'dotnet-trace collect', () => act('diag.trace', { pid: F.pid, seconds: Number(F.seconds), profile: F.profile || null, format: F.format }, 'Trace saved.'), {
          label: 'Collect trace',
          disabled: busy || !F.pid || !has('dotnet-trace')
        })
      ),
      h(
        'div',
        { class: 'form-row' },
        ic('dump'),
        h('span', { class: 'label' }, 'Dump'),
        select({
          value: F.dumpType,
          options: [
            { value: 'Mini', label: 'Mini (stacks, modules)' },
            { value: 'Triage', label: 'Triage (Mini without PII)' },
            { value: 'Heap', label: 'Heap (with managed heap)' },
            { value: 'Full', label: 'Full (all memory)' }
          ],
          onChange: (v) => ((F.dumpType = v), ctx.redraw())
        }),
        tb('dump', 'dotnet-dump collect', () => act('diag.dump', { pid: F.pid, type: F.dumpType }, 'Dump saved.'), { label: 'Collect dump', disabled: busy || !F.pid || !has('dotnet-dump') }),
        tb('database', 'dotnet-gcdump collect: the managed heap\'s objects (opens in Visual Studio or PerfView)', () => act('diag.gcdump', { pid: F.pid }, 'GC heap dump saved.'), {
          label: 'GC heap dump',
          disabled: busy || !F.pid || !has('dotnet-gcdump')
        })
      )
    )
    const artifacts = s.artifacts.length
      ? h(
          'table',
          { class: 'grid' },
          h('colgroup', null, h('col', { style: { width: '26px' } }), h('col'), h('col', { style: { width: '100px' } }), h('col', { style: { width: '70px' } }), h('col', { style: { width: '80px' } }), h('col', { style: { width: '70px' } })),
          h('thead', null, h('tr', null, h('th'), h('th', null, 'File'), h('th', null, 'Kind'), h('th', { class: 'num' }, 'Size'), h('th', null, 'When'), h('th'))),
          h(
            'tbody',
            null,
            s.artifacts.map((a) =>
              h(
                'tr',
                { title: a.file },
                h('td', { class: 'ic-cell' }, ic(a.kind === 'dump' || a.kind === 'gcdump' ? 'dump' : 'trace')),
                h('td', null, a.name),
                h('td', { class: 'muted' }, KIND_LABEL[a.kind]),
                h('td', { class: 'num muted' }, size(a.size)),
                h('td', { class: 'muted' }, relTime(a.at)),
                h(
                  'td',
                  { class: 'actions-cell' },
                  h(
                    'span',
                    { class: 'row-actions' },
                    tb('save', 'Save a copy…', () => save(a), { disabled: F.saving === a.file }),
                    tb('copy', 'Copy the path', () => copy(a.file)),
                    confirmTb(`del-${a.file}`, 'trash', 'Delete the file', '', () => act('diag.delete', { file: a.file }))
                  )
                )
              )
            )
          )
        )
      : h('div', { class: 'note' }, 'No traces or dumps yet.')

    return [
      bar,
      s.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), s.busy) : null,
      s.error ? h('div', { class: 'note err' }, s.error) : null,
      missing.length
        ? h(
            'div',
            { class: 'form-row' },
            ic('warning'),
            h('span', { class: 'muted' }, `Not installed: ${missing.join(', ')}.`),
            missing.map((t) => tb('plus', `dotnet tool install --global ${t}`, () => act('diag.installTool', { tool: t }, `${t} installed.`), { label: `Install ${t}`, disabled: busy }))
          )
        : null,
      h(
        'div',
        { class: 'body', dataset: { scroll: 'diag' } },
        section('Live counters'),
        charts(s),
        section('Capture', target ? h('span', { class: 'muted' }, `${target.name} · pid ${target.pid}`) : null),
        capture,
        section(
          'Captures',
          s.folder ? tb('copy', `Copy the folder path: ${s.folder}`, () => copy(s.folder!)) : null,
          s.artifacts.some((a) => a.kind === 'speedscope') ? tb('globe', 'Open speedscope.app (drop a .speedscope.json on it)', () => ctx.openUrl('https://www.speedscope.app/')) : null
        ),
        artifacts
      )
    ]
  }
}
