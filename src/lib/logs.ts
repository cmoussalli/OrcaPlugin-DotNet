// Turns raw process output into log lines with a level, and keeps a bounded buffer per source.
// Understands Microsoft.Extensions.Logging's console format, Serilog's console template,
// JSON / CLEF lines (Serilog compact, the JSON console formatter) and MSBuild diagnostics.
import type { LogLevel, LogLine } from '../protocol.ts'

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g
export const stripAnsi = (text: string): string => text.replace(ANSI, '')

const MS_LEVELS: Record<string, LogLevel> = {
  trce: 'trace',
  dbug: 'debug',
  info: 'info',
  warn: 'warn',
  fail: 'error',
  crit: 'critical'
}

const NAMED_LEVELS: Record<string, LogLevel> = {
  vrb: 'trace',
  verbose: 'trace',
  trace: 'trace',
  dbg: 'debug',
  debug: 'debug',
  inf: 'info',
  info: 'info',
  information: 'info',
  wrn: 'warn',
  warn: 'warn',
  warning: 'warn',
  err: 'error',
  error: 'error',
  ftl: 'critical',
  fatal: 'critical',
  crit: 'critical',
  critical: 'critical'
}

const LOGCAT_LEVELS: Record<string, LogLevel> = { V: 'trace', D: 'debug', I: 'info', W: 'warn', E: 'error', F: 'critical', A: 'critical' }

const MAX_TEXT = 2000

export type Parsed = {
  level: LogLevel
  text: string
  category?: string
  /** Extra lines the entry carries (a JSON entry's exception). */
  extra?: string[]
  cont?: boolean
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/** A JSON log line, or null when the line is not one. */
export function parseJsonLine(line: string): Parsed | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return null
  }
  const rawLevel = str(obj['@l']) ?? str(obj.Level) ?? str(obj.level) ?? str(obj.LogLevel) ?? str(obj.severity)
  // CLEF leaves @l out for Information.
  const level = rawLevel ? NAMED_LEVELS[rawLevel.toLowerCase()] ?? 'info' : '@t' in obj ? 'info' : null
  const message =
    str(obj['@m']) ??
    str(obj.RenderedMessage) ??
    str(obj.Message) ??
    str(obj.message) ??
    str(obj['@mt']) ??
    str(obj.MessageTemplate) ??
    str(obj.msg)
  if (!level && !message) return null
  const props = (obj.Properties ?? obj.State ?? {}) as Record<string, unknown>
  const category =
    str(obj.Category) ?? str(obj.SourceContext) ?? str(props.SourceContext) ?? str(obj.category) ?? undefined
  const exception = str(obj['@x']) ?? str(obj.Exception) ?? str(obj.exception)
  return {
    level: level ?? 'info',
    text: message ?? trimmed,
    category,
    extra: exception ? exception.split(/\r?\n/) : undefined
  }
}

/** Classifies one line of output. `previous` is the level of the entry before it. */
export function parseLine(line: string, stream: 'out' | 'err', previous: LogLevel | null): Parsed {
  const text = stripAnsi(line).replace(/\s+$/, '')

  const ms = /^(trce|dbug|info|warn|fail|crit): (.*)$/.exec(text)
  if (ms) return { level: MS_LEVELS[ms[1]], text: ms[2], category: ms[2].replace(/\[\d+\]$/, '') }

  const json = parseJsonLine(text)
  if (json) return json

  // Android logcat, threadtime (`12-07 19:45:01.123  3109  3125 I DOTNET  : text`) or brief (`I/DOTNET( 3109): text`).
  const logcat =
    /^\d\d-\d\d\s+\d\d:\d\d:\d\d\.\d+\s+\d+\s+\d+\s+([VDIWEFA])\s+(.*?)\s*:\s?(.*)$/.exec(text) ?? /^([VDIWEFA])\/([^(]+?)\(\s*\d+\):\s?(.*)$/.exec(text)
  if (logcat) return { level: LOGCAT_LEVELS[logcat[1]], text: `${logcat[2]}: ${logcat[3]}`, category: logcat[2] }

  // Serilog's default console template: [12:00:00 INF] Message
  const serilog = /^\[(?:[\d:.\- T]+\s+)?(VRB|DBG|INF|WRN|ERR|FTL)\]\s?(.*)$/.exec(text)
  if (serilog) return { level: NAMED_LEVELS[serilog[1].toLowerCase()], text: serilog[2] }

  // Common bracketed or prefixed levels: "2024-01-01 12:00:00 [Error] ..." / "ERROR: ..."
  const bracketed = /^(?:\S+\s+\S+\s+)?\[(Verbose|Debug|Information|Info|Warning|Warn|Error|Fatal|Critical)\]\s?(.*)$/i.exec(text)
  if (bracketed) return { level: NAMED_LEVELS[bracketed[1].toLowerCase()], text }

  if (previous && (/^\s{2,}|^\t/.test(text) || /^\s*---\s*(End of|>)/.test(text)))
    return { level: previous, text, cont: true }

  if (/:\s+error\s+[A-Z]+\d*\s*:/.test(text)) return { level: 'error', text }
  if (/:\s+warning\s+[A-Z]+\d*\s*:/.test(text)) return { level: 'warn', text }
  if (/^Unhandled exception\.|^(System|Microsoft)\.[\w.]+Exception\b|^\s*at \S+\(.*\)/.test(text))
    return { level: 'error', text }
  if (/^dotnet watch\b/.test(text))
    return { level: /error|fail|crash|exited with/i.test(text) ? 'error' : 'debug', text }

  return { level: stream === 'err' ? 'warn' : 'none', text }
}

/** Splits streamed chunks into whole lines, keeping a partial tail for the next chunk. */
export class LineSplitter {
  private tail = ''

  push(chunk: string): string[] {
    const data = this.tail + chunk
    const parts = data.split(/\r?\n/)
    this.tail = parts.pop() ?? ''
    return parts
  }

  flush(): string[] {
    const rest = this.tail
    this.tail = ''
    return rest ? [rest] : []
  }
}

/** A bounded log for one source (a project run, or the build output). */
export class LogBuffer {
  private lines: LogLine[] = []
  private lastLevel: LogLevel | null = null
  private pending: LogLine[] = []

  constructor(
    private readonly capacity: number,
    private readonly nextSeq: () => number
  ) {}

  /** Adds one raw line; returns the lines it produced (a JSON entry may produce several). */
  add(raw: string, stream: 'out' | 'err' | 'sys'): LogLine[] {
    const at = Date.now()
    const produced: LogLine[] = []
    if (stream === 'sys') {
      produced.push({ seq: this.nextSeq(), at, stream, level: 'debug', text: raw.slice(0, MAX_TEXT) })
    } else {
      const parsed = parseLine(raw, stream, this.lastLevel)
      if (!parsed.text && !parsed.extra) return []
      produced.push({
        seq: this.nextSeq(),
        at,
        stream,
        level: parsed.level,
        text: parsed.text.slice(0, MAX_TEXT),
        ...(parsed.category ? { category: parsed.category } : {}),
        ...(parsed.cont ? { cont: true } : {})
      })
      for (const extra of parsed.extra ?? []) {
        if (!extra.trim()) continue
        produced.push({ seq: this.nextSeq(), at, stream, level: parsed.level, text: extra.slice(0, MAX_TEXT), cont: true })
      }
      // An unclassified line ends the previous entry unless it is indented.
      this.lastLevel = parsed.level === 'none' ? null : parsed.level
    }
    this.lines.push(...produced)
    if (this.lines.length > this.capacity) this.lines.splice(0, this.lines.length - this.capacity)
    this.pending.push(...produced)
    return produced
  }

  /** Lines added since the last drain, for the next post to panels. */
  drain(): LogLine[] {
    const out = this.pending
    this.pending = []
    return out
  }

  tail(limit: number): LogLine[] {
    return this.lines.slice(-limit)
  }

  clear(): void {
    this.lines = []
    this.pending = []
    this.lastLevel = null
  }

  /** The entry starting at `seq`, with its continuation lines (stack trace, message body). */
  entry(seq: number): LogLine[] {
    let i = this.lines.findIndex((l) => l.seq === seq)
    if (i < 0) return []
    // Walk back to the head if a continuation line was picked.
    while (i > 0 && this.lines[i].cont) i--
    const out = [this.lines[i]]
    for (let j = i + 1; j < this.lines.length && this.lines[j].cont; j++) out.push(this.lines[j])
    return out
  }
}

/** The first `file:line` a stack trace or diagnostic in this text points at. */
export function findLocation(text: string): { file: string; line: number } | null {
  const stack = /\bin (.+?):line (\d+)/.exec(text)
  if (stack) return { file: stack[1].trim(), line: Number(stack[2]) }
  const canonical = /((?:[A-Za-z]:)?[\\/][^():\n]+\.\w+)\((\d+)(?:,\d+)*\)/.exec(text)
  if (canonical) return { file: canonical[1], line: Number(canonical[2]) }
  return null
}
