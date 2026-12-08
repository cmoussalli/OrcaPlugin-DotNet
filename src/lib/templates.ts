// 10. Scaffolding: `dotnet new list --columns-all` and `dotnet new <template> --help` parsers.
import type { TemplateDetails, TemplateInfo, TemplateOption } from '../protocol.ts'

/**
 * The template table. Columns are found from the dashed line under the header, so widths and
 * column order do not matter. Names longer than the column come truncated with "..." by dotnet;
 * the template's own help has the full one.
 */
export function parseTemplateList(text: string): TemplateInfo[] {
  const lines = text.split(/\r?\n/)
  const dashAt = lines.findIndex((l) => /^-{3,}(\s+-{3,})+\s*$/.test(l))
  if (dashAt < 1) return []
  const header = lines[dashAt - 1]
  const spans: { start: number; end: number; name: string }[] = []
  for (const m of lines[dashAt].matchAll(/-+/g)) spans.push({ start: m.index!, end: m.index! + m[0].length, name: '' })
  for (let i = 0; i < spans.length; i++) {
    const next = spans[i + 1]?.start ?? Infinity
    spans[i].name = header.slice(spans[i].start, next === Infinity ? undefined : next).trim().toLowerCase()
  }
  const cell = (line: string, name: string): string => {
    const i = spans.findIndex((s) => s.name === name)
    if (i < 0) return ''
    const next = spans[i + 1]?.start
    return line.slice(spans[i].start, next).trim()
  }
  const out: TemplateInfo[] = []
  for (const line of lines.slice(dashAt + 1)) {
    if (!line.trim()) break
    const shortNames = cell(line, 'short name').split(',').map((s) => s.trim()).filter(Boolean)
    if (!shortNames.length) continue
    const langs = cell(line, 'language')
    const languages = langs.split(',').map((l) => l.trim().replace(/^\[|\]$/g, '')).filter(Boolean)
    const defaultLanguage = /\[([^\]]+)\]/.exec(langs)?.[1] ?? languages[0] ?? null
    out.push({
      name: cell(line, 'template name'),
      shortNames,
      languages,
      defaultLanguage,
      type: cell(line, 'type') || 'project',
      author: cell(line, 'author'),
      tags: cell(line, 'tags').split('/').map((t) => t.trim()).filter(Boolean)
    })
  }
  return out
}

/** Options and choices from `dotnet new <template> --help`, so the panel can draw a form. */
export function parseTemplateHelp(text: string, shortName: string): TemplateDetails {
  const lines = text.split(/\r?\n/).filter((l) => !/^(Warning|Details):/.test(l))
  const first = lines.findIndex((l) => l.trim())
  const title = first >= 0 ? lines[first].trim() : shortName
  const description = /^Description:\s*(.*)$/m.exec(lines.join('\n'))?.[1].trim() ?? ''
  const options: TemplateOption[] = []
  const at = lines.findIndex((l) => /^Template options:/.test(l))
  if (at >= 0) {
    let cur: TemplateOption | null = null
    let inChoices = false
    for (const line of lines.slice(at + 1)) {
      if (!line.trim()) continue
      if (!/^\s/.test(line)) break
      const opt = /^ {2}(-[^\s<,]+(?:, -[^\s<,]+)*)(?: <([^>]*)>)?(?:\s{2,}(.*))?$/.exec(line)
      if (opt) {
        const names = opt[1].split(', ')
        const long = names.find((n) => n.startsWith('--')) ?? names[names.length - 1]
        cur = {
          name: long.replace(/^-+/, ''),
          alias: names.find((n) => n !== long) ?? null,
          type: 'string',
          description: (opt[3] ?? '').trim(),
          choices: [],
          default: null
        }
        inChoices = false
        options.push(cur)
        continue
      }
      if (!cur) continue
      const t = line.trim()
      const type = /^Type:\s*(\S+)/.exec(t)
      const def = /^Default:\s*(.*)$/.exec(t)
      if (type) {
        cur.type = type[1]
        inChoices = type[1] === 'choice'
      } else if (def) {
        cur.default = def[1].trim()
        inChoices = false
      } else if (/^Required:/.test(t)) inChoices = false
      else if (inChoices) {
        const m = /^(\S+)\s*(.*)$/.exec(t)
        if (m) cur.choices.push({ value: m[1], description: m[2].trim() })
      } else cur.description = `${cur.description} ${t}`.trim()
    }
  }
  return { shortName, title, description, options }
}

/** `dotnet new` arguments for the options the person changed from their defaults. */
export function templateArgs(options: TemplateOption[], values: Record<string, string | boolean>): string[] {
  const args: string[] = []
  for (const o of options) {
    if (!(o.name in values)) continue
    const v = values[o.name]
    if (o.type === 'bool') {
      const on = v === true || v === 'true'
      const def = (o.default ?? 'false').toLowerCase() === 'true'
      if (on !== def) args.push(`--${o.name}`, String(on))
    } else {
      const s = String(v).trim()
      if (s && s !== (o.default ?? '')) args.push(`--${o.name}`, s)
    }
  }
  return args
}

/** A name dotnet new and MSBuild accept as a project or item name. */
export const validItemName = (name: string): boolean => /^[A-Za-z_][\w.-]*$/.test(name) && !/\.\.|\.$/.test(name)
