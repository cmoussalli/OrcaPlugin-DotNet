// Parses MSBuild's canonical error format, which `dotnet build`, `dotnet run` and
// `dotnet format --verify-no-changes` all print:
//   C:\src\Api\Program.cs(12,5): error CS0103: The name 'x' does not exist [C:\src\Api\Api.csproj]
//   C:\src\Api\Api.csproj : error NU1101: Unable to find package Foo.
//   MSBUILD : error MSB1009: Project file does not exist.
import type { Diagnostic } from '../protocol.ts'

const CANONICAL =
  /^\s*(?<origin>.+?)(?:\((?<line>\d+)(?:,(?<col>\d+))?(?:,\d+,\d+)?\))?\s*:\s+(?<sev>error|warning)\s+(?<code>[A-Za-z][\w.]*)\s*:\s*(?<msg>.*?)(?:\s+\[(?<proj>[^\]]+?)(?:::[^\]]*)?\])?\s*$/i

export function parseDiagnostic(line: string): Diagnostic | null {
  if (!/\b(error|warning)\b/i.test(line)) return null
  const m = CANONICAL.exec(line)
  if (!m?.groups) return null
  const { origin, line: ln, col, sev, code, msg, proj } = m.groups
  // A tool name (MSBUILD, CSC, EXEC) is not a file; anything with an extension or a path is.
  const isFile = /[\\/]/.test(origin) || /\.[A-Za-z0-9]{1,8}$/.test(origin.trim())
  return {
    severity: sev.toLowerCase() === 'error' ? 'error' : 'warning',
    code,
    message: msg.trim(),
    file: isFile ? origin.trim() : null,
    line: ln ? Number(ln) : null,
    column: col ? Number(col) : null,
    project: proj ?? null
  }
}

const keyOf = (d: Diagnostic): string =>
  [d.severity, d.code, d.file ?? '', d.line ?? '', d.column ?? '', d.message].join('|')

/** Collects diagnostics, dropping the repeats MSBuild prints again in its summary. */
export class DiagnosticCollector {
  private readonly seen = new Set<string>()
  readonly items: Diagnostic[] = []

  add(line: string): Diagnostic | null {
    const d = parseDiagnostic(line)
    if (!d) return null
    const key = keyOf(d)
    if (this.seen.has(key)) return null
    this.seen.add(key)
    this.items.push(d)
    return d
  }

  get errors(): number {
    return this.items.filter((d) => d.severity === 'error').length
  }

  get warnings(): number {
    return this.items.filter((d) => d.severity === 'warning').length
  }
}

/** Errors first, then by file and line. */
export function sortDiagnostics(items: Diagnostic[]): Diagnostic[] {
  return [...items].sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) ||
      (a.file ?? '').localeCompare(b.file ?? '') ||
      (a.line ?? 0) - (b.line ?? 0)
  )
}
