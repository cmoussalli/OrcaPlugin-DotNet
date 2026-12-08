// EF Core tool output: `dotnet ef … --json --prefix-output` prefixes every line with its kind
// (info:, data:, warn:, error:, verbose:); the JSON answer is the `data:` lines.
import type { EfContext, EfMigration } from '../protocol.ts'

export type EfOutput = { data: string; errors: string[]; warnings: string[]; info: string[] }

export function splitEfOutput(output: string): EfOutput {
  const out: EfOutput = { data: '', errors: [], warnings: [], info: [] }
  const data: string[] = []
  let last: string[] | null = null
  for (const raw of output.split(/\r?\n/)) {
    const m = /^(data|error|warn|info|verbose):\s?(.*)$/.exec(raw)
    if (m) {
      const [, kind, rest] = m
      if (kind === 'data') {
        data.push(rest)
        last = null
      } else if (kind === 'error')
        // dotnet ef relays the build's stderr as error:, MSBuild warnings (NU1903, CS8618…) included.
        (last = /:\s+warning\s+[A-Z]+\d+\s*:/.test(rest) ? out.warnings : out.errors).push(rest.trim())
      else if (kind === 'warn') (last = out.warnings).push(rest.trim())
      else if (kind === 'info') (last = out.info).push(rest.trim())
      else last = null
    } else if (raw.trim() && last) {
      // An unprefixed line continues the previous message (multi-line exceptions).
      last[last.length - 1] += `\n${raw}`
    } else if (raw.trim() && /\b(error|exception)\b/i.test(raw)) out.errors.push(raw.trim())
  }
  out.data = data.join('\n')
  return out
}

function json(data: string): unknown {
  const start = data.search(/[[{]/)
  if (start < 0) return null
  try {
    return JSON.parse(data.slice(start))
  } catch {
    return null
  }
}

export function parseMigrations(output: string): EfMigration[] | null {
  const value = json(splitEfOutput(output).data)
  if (!Array.isArray(value)) return null
  return value.map((m: Record<string, unknown>) => ({
    id: String(m.id ?? ''),
    name: String(m.name ?? m.safeName ?? m.id ?? ''),
    applied: typeof m.applied === 'boolean' ? m.applied : null
  }))
}

export function parseContexts(output: string): EfContext[] | null {
  const value = json(splitEfOutput(output).data)
  if (!Array.isArray(value)) return null
  return value.map((c: Record<string, unknown>) => ({
    name: String(c.safeName ?? c.name ?? ''),
    fullName: String(c.fullName ?? c.name ?? '')
  }))
}

/** "Entity Framework Core .NET Command-line Tools\n9.0.1" → "9.0.1". */
export function parseEfVersion(output: string): string | null {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (const line of lines.reverse()) {
    const m = /^(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(line)
    if (m) return m[1]
  }
  return null
}

/** The most useful error line of a failed `dotnet ef` run. */
export function efError(output: string): string {
  const { errors } = splitEfOutput(output)
  if (errors.length) return errors.join('\n').slice(0, 2000)
  const lines = output.split(/\r?\n/).filter((l) => l.trim())
  return lines.slice(-4).join('\n').slice(0, 2000) || 'dotnet ef failed without output.'
}

/** Migration names become C# class names. */
export const validMigrationName = (name: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
