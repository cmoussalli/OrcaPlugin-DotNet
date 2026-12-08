// 12. Diagnostics: the CSV `dotnet-counters collect --format csv` writes, turned into a few series
// for small charts. Understands the System.Runtime meter of .NET 9+ (`dotnet.process.cpu.time`)
// and the EventCounters of older runtimes (`CPU Usage (%)`), so either kind of app charts the same.
import type { CounterSample, CounterSeries } from '../protocol.ts'

export const SERIES: CounterSeries[] = [
  { key: 'cpu', label: 'CPU', unit: '%' },
  { key: 'workingSet', label: 'Working set', unit: 'MB' },
  { key: 'gcHeap', label: 'GC heap', unit: 'MB' },
  { key: 'allocRate', label: 'Allocations', unit: 'MB/s' },
  { key: 'gcRate', label: 'GCs', unit: '/s' },
  { key: 'threads', label: 'Thread pool threads', unit: '' },
  { key: 'exceptions', label: 'Exceptions', unit: '/s' },
  { key: 'activeRequests', label: 'Active requests', unit: '' },
  { key: 'requestRate', label: 'Requests', unit: '/s' },
  { key: 'requestP95', label: 'Request p95', unit: 'ms' }
]

const MB = 1024 * 1024

export type CounterRow = { stamp: string; provider: string; name: string; tags: Record<string, string>; type: string; value: number }

/**
 * One CSV line: `Timestamp,Provider,Counter Name,Counter Type,Mean/Increment`. The timestamp is
 * culture-formatted and the counter name may carry `[tag=value;…]`, so fields are taken from both
 * ends and the provider is the first field after the timestamp that looks like a provider name.
 */
export function parseCounterLine(line: string): CounterRow | null {
  const f = line.split(',')
  if (f.length < 5 || f[0] === 'Timestamp') return null
  const value = Number(f[f.length - 1])
  const type = f[f.length - 2]
  if (!Number.isFinite(value)) return null
  let p = 1
  while (p < f.length - 3 && !/^[A-Za-z][\w.-]*$/.test(f[p])) p++
  const stamp = f.slice(0, p).join(',')
  const provider = f[p]
  const full = f.slice(p + 1, f.length - 2).join(',')
  const tagged = /^(.*?)\[(.*)\]$/.exec(full)
  const tags: Record<string, string> = {}
  if (tagged)
    for (const kv of tagged[2].split(';')) {
      const eq = kv.indexOf('=')
      if (eq > 0) tags[kv.slice(0, eq)] = kv.slice(eq + 1)
    }
  return { stamp, provider, name: (tagged ? tagged[1] : full).trim(), tags, type, value }
}

/** The counter's name without its unit: `dotnet.gc.collections ({collection} / 1 sec)` → `dotnet.gc.collections`. */
const bare = (name: string): string => name.replace(/\s*\([^)]*\)\s*$/, '').trim()

/** Folds the rows of one interval into chart values. */
export function sampleOf(rows: CounterRow[], cpuCount: number): Record<string, number> {
  const v: Record<string, number> = {}
  const add = (key: string, n: number) => (v[key] = (v[key] ?? 0) + n)
  const max = (key: string, n: number) => (v[key] = Math.max(v[key] ?? 0, n))
  let cpus = cpuCount
  for (const r of rows) if (bare(r.name) === 'dotnet.process.cpu.count' && r.value > 0) cpus = r.value
  for (const r of rows) {
    const n = bare(r.name)
    switch (n) {
      // System.Runtime meter (.NET 9+)
      case 'dotnet.process.cpu.time':
        add('cpu', (r.value / Math.max(1, cpus)) * 100)
        break
      case 'dotnet.process.memory.working_set':
        v.workingSet = r.value / MB
        break
      case 'dotnet.gc.last_collection.heap.size':
        add('gcHeap', r.value / MB)
        break
      case 'dotnet.gc.heap.total_allocated':
        v.allocRate = r.value / MB
        break
      case 'dotnet.gc.collections':
        add('gcRate', r.value)
        break
      case 'dotnet.thread_pool.thread.count':
        v.threads = r.value
        break
      case 'dotnet.exceptions':
        add('exceptions', r.value)
        break
      // ASP.NET Core meters
      case 'http.server.active_requests':
        add('activeRequests', r.value)
        break
      case 'http.server.request.duration':
        if (r.tags.Percentile === '95') max('requestP95', r.value * 1000)
        break
      // EventCounters (older runtimes, or dotnet-counters asked for them)
      case 'CPU Usage':
        v.cpu = r.value
        break
      case 'Working Set':
        v.workingSet = r.value
        break
      case 'GC Heap Size':
        v.gcHeap = r.value
        break
      case 'Allocation Rate':
        v.allocRate = r.value / MB
        break
      case 'Gen 0 GC Count':
      case 'Gen 1 GC Count':
      case 'Gen 2 GC Count':
        add('gcRate', r.value)
        break
      case 'ThreadPool Thread Count':
        v.threads = r.value
        break
      case 'Exception Count':
        v.exceptions = r.value
        break
      case 'Current Requests':
        v.activeRequests = r.value
        break
      case 'Request Rate':
        v.requestRate = r.value
        break
    }
  }
  // A rate with no row in an interval had nothing to count.
  if (rows.some((r) => r.provider === 'System.Runtime')) for (const k of ['gcRate', 'exceptions', 'allocRate']) v[k] ??= 0
  for (const k of Object.keys(v)) v[k] = Math.round(v[k] * 100) / 100
  return v
}

/**
 * Takes the CSV as the tool appends it (in pieces, cut anywhere) and yields one sample per
 * timestamp once the next timestamp shows the interval is complete.
 */
export class CounterCsv {
  private partial = ''
  private stamp: string | null = null
  private rows: CounterRow[] = []

  constructor(private readonly cpuCount: number) {}

  push(chunk: string, now = Date.now()): CounterSample[] {
    const text = this.partial + chunk
    const lines = text.split(/\r?\n/)
    this.partial = lines.pop() ?? ''
    const out: CounterSample[] = []
    for (const line of lines) {
      const row = parseCounterLine(line)
      if (!row) continue
      if (this.stamp !== null && row.stamp !== this.stamp) out.push(this.take(now))
      this.stamp = row.stamp
      this.rows.push(row)
    }
    return out
  }

  /** The interval in progress, at the end of a session. */
  flush(now = Date.now()): CounterSample[] {
    const rest = this.partial ? this.push('\n', now) : []
    return this.rows.length ? [...rest, this.take(now)] : rest
  }

  private take(now: number): CounterSample {
    const sample = { at: now, stamp: this.stamp ?? '', values: sampleOf(this.rows, this.cpuCount) }
    this.rows = []
    return sample
  }
}

/** `--duration` takes dd:hh:mm:ss. */
export function toolDuration(seconds: number): string {
  const s = Math.max(1, Math.round(seconds))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(Math.floor(s / 86400))}:${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}

/** `dotnet-trace list-profiles`: the profiles `collect` takes (Linux-only ones left out). */
export function parseTraceProfiles(text: string): { name: string; description: string }[] {
  const out: { name: string; description: string }[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s+([\w-]+)(?:\s+\(([^)]*)\))?\s+-\s+(.*)$/.exec(line)
    if (!m || (m[2] && !m[2].split(',').map((s) => s.trim()).includes('collect'))) continue
    out.push({ name: m[1], description: m[3].trim() })
  }
  return out
}
