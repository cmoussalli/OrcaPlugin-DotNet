// Test discovery and results: `dotnet test --list-tests` output, TRX result files, Cobertura
// coverage reports, and VSTest filter expressions. Pure: strings in, data out.
import type { CoverageEntry, CoverageReport, TestOutcome } from '../protocol.ts'
import { findLocation } from './logs.ts'
import { attrs, elements, text } from './xml.ts'

/** Test names printed after "The following Tests are available:" (one block per project). */
export function parseListTests(output: string): string[] {
  const out: string[] = []
  let inside = false
  for (const raw of output.split(/\r?\n/)) {
    if (/The following Tests are available:/i.test(raw)) {
      inside = true
      continue
    }
    if (!inside) continue
    if (/^\s{2,}\S/.test(raw)) out.push(raw.trim())
    else if (raw.trim()) inside = false
  }
  return [...new Set(out)]
}

/** `Ns.Sub.Class.Method(x: 1)` → its parts; the filter name drops the arguments. */
export function splitTestName(fullName: string): { namespace: string; className: string; method: string; args: string; filterName: string } {
  const paren = fullName.indexOf('(')
  const base = paren > 0 ? fullName.slice(0, paren) : fullName
  const args = paren > 0 ? fullName.slice(paren) : ''
  const parts = base.split('.')
  const method = parts.pop() ?? base
  const className = parts.pop() ?? ''
  return { namespace: parts.join('.'), className, method, args, filterName: base }
}

const escapeFilter = (value: string): string => value.replace(/[\\()&|=!~]/g, (c) => `\\${c}`)

/** A `--filter` expression matching exactly these tests (by name without arguments). */
export function filterFor(filterNames: string[]): string {
  return [...new Set(filterNames)].map((n) => `FullyQualifiedName=${escapeFilter(n)}`).join('|')
}

/** "00:00:01.2345678" → milliseconds. */
export function parseDuration(value: string | undefined): number | null {
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(value ?? '')
  if (!m) return null
  return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000)
}

export function mapOutcome(outcome: string | undefined): TestOutcome {
  switch ((outcome ?? '').toLowerCase()) {
    case 'passed':
    case 'passedbutrunaborted':
      return 'passed'
    case 'failed':
    case 'error':
    case 'timeout':
    case 'aborted':
      return 'failed'
    case 'notexecuted':
    case 'inconclusive':
    case 'notrunnable':
    case 'skipped':
      return 'skipped'
    default:
      return 'notrun'
  }
}

export type TrxResult = {
  name: string
  outcome: TestOutcome
  durationMs: number | null
  message: string | null
  stackTrace: string | null
  stdout: string | null
  location: { file: string; line: number } | null
  /** The test assembly the result came from. */
  storage: string | null
}

export function parseTrx(xml: string): TrxResult[] {
  const storageById = new Map<string, string>()
  for (const def of elements(xml, 'UnitTest')) if (def.attrs.id) storageById.set(def.attrs.id, def.attrs.storage ?? '')
  return elements(xml, 'UnitTestResult').map((r) => {
    const message = text(r.inner, 'Message')
    const stackTrace = text(r.inner, 'StackTrace')
    const stdout = text(r.inner, 'StdOut')
    return {
      name: r.attrs.testName ?? '',
      outcome: mapOutcome(r.attrs.outcome),
      durationMs: parseDuration(r.attrs.duration),
      message: message?.trim() || null,
      stackTrace: stackTrace?.trim() || null,
      stdout: stdout?.trim() || null,
      location: stackTrace ? findLocation(stackTrace) : null,
      storage: storageById.get(r.attrs.testId ?? '') || null
    }
  })
}

type LineHits = Map<string, number>

function packageLines(inner: string): LineHits {
  const hits: LineHits = new Map()
  for (const cls of elements(inner, 'class')) {
    const file = cls.attrs.filename ?? cls.attrs.name ?? ''
    // Method elements repeat the class's lines; count each line of the class once.
    const own = cls.inner.replace(/<methods>[\s\S]*?<\/methods>/g, '')
    for (const m of own.matchAll(/<line\s[^>]*>/g)) {
      const a = attrs(m[0])
      const key = `${file}:${a.number}`
      hits.set(key, Math.max(hits.get(key) ?? 0, Number(a.hits ?? 0)))
    }
  }
  return hits
}

const rate = (covered: number, valid: number): number => (valid ? covered / valid : 0)

/**
 * Merges Cobertura reports (one per test project). A library covered by two test projects
 * counts a line as covered when either run hit it.
 */
export function mergeCobertura(reports: string[], at = Date.now()): CoverageReport | null {
  const byPackage = new Map<string, { lines: LineHits; branchRate: number }>()
  for (const xml of reports) {
    for (const pkg of elements(xml, 'package')) {
      const name = pkg.attrs.name ?? '?'
      const entry = byPackage.get(name) ?? { lines: new Map(), branchRate: 0 }
      for (const [key, hits] of packageLines(pkg.inner)) entry.lines.set(key, Math.max(entry.lines.get(key) ?? 0, hits))
      entry.branchRate = Math.max(entry.branchRate, Number(pkg.attrs['branch-rate'] ?? 0))
      byPackage.set(name, entry)
    }
  }
  if (!reports.length) return null
  const packages: CoverageEntry[] = [...byPackage].map(([name, { lines, branchRate }]) => {
    const linesValid = lines.size
    const linesCovered = [...lines.values()].filter((h) => h > 0).length
    return { name, lineRate: rate(linesCovered, linesValid), branchRate, linesCovered, linesValid }
  })
  packages.sort((a, b) => a.name.localeCompare(b.name))
  const linesCovered = packages.reduce((n, p) => n + p.linesCovered, 0)
  const linesValid = packages.reduce((n, p) => n + p.linesValid, 0)
  const branchRate = packages.length ? packages.reduce((n, p) => n + p.branchRate, 0) / packages.length : 0
  return { name: 'Total', at, lineRate: rate(linesCovered, linesValid), branchRate, linesCovered, linesValid, packages }
}
