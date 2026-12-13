// NuGet: `dotnet list package --format json` output, Directory.Packages.props (Central Package
// Management), version ordering, and nuget.org search results. Pure: strings in, data out.
import type { NugetSearchResult, PackageRef } from '../protocol.ts'
import { attrs, elements, encodeXml } from './xml.ts'

type ListJson = {
  projects?: {
    path: string
    frameworks?: {
      framework: string
      topLevelPackages?: {
        id: string
        requestedVersion?: string
        resolvedVersion?: string
        latestVersion?: string
        vulnerabilities?: { severity?: string; advisoryurl?: string }[]
      }[]
    }[]
  }[]
  problems?: { project?: string; level?: string; text?: string }[]
}

/** The JSON document in `dotnet list package --format json` output (warnings may precede it). */
export function readListJson(output: string): ListJson | null {
  const start = output.indexOf('{')
  if (start < 0) return null
  try {
    return JSON.parse(output.slice(start)) as ListJson
  } catch {
    return null
  }
}

export const samePath = (a: string, b: string, windows: boolean): boolean => {
  const norm = (p: string) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '')
  return windows ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b)
}

/**
 * One row per project and package. `projectIds` resolves the paths the JSON names (forward
 * slashes, any case on Windows) to discovery ids.
 */
export function parsePackageList(
  output: string,
  projectIds: string[],
  windows: boolean
): { packages: PackageRef[]; problems: string[] } {
  const json = readListJson(output)
  if (!json) return { packages: [], problems: [output.trim().split(/\r?\n/).slice(-3).join(' ') || 'No output from dotnet list package.'] }
  const rows = new Map<string, PackageRef>()
  for (const project of json.projects ?? []) {
    const projectId = projectIds.find((id) => samePath(id, project.path, windows)) ?? project.path
    for (const fw of project.frameworks ?? [])
      for (const p of fw.topLevelPackages ?? []) {
        const key = `${projectId}|${p.id.toLowerCase()}`
        const row =
          rows.get(key) ??
          ({
            id: p.id,
            projectId,
            requested: p.requestedVersion ?? null,
            resolved: p.resolvedVersion ?? null,
            latest: null,
            vulnerabilities: [],
            frameworks: [],
            central: false
          } satisfies PackageRef)
        row.frameworks.push(fw.framework)
        if (p.latestVersion && p.latestVersion !== p.resolvedVersion) row.latest = p.latestVersion
        for (const v of p.vulnerabilities ?? [])
          if (!row.vulnerabilities.some((x) => x.advisoryUrl === v.advisoryurl))
            row.vulnerabilities.push({ severity: v.severity ?? 'Unknown', advisoryUrl: v.advisoryurl ?? '' })
        rows.set(key, row)
      }
  }
  const problems = (json.problems ?? []).map((p) => p.text ?? '').filter(Boolean)
  return { packages: [...rows.values()], problems }
}

/** Copies `latest` and `vulnerabilities` from a `--outdated` or `--vulnerable` listing. */
export function mergePackageInfo(base: PackageRef[], extra: PackageRef[], what: 'outdated' | 'vulnerable'): PackageRef[] {
  const index = new Map(extra.map((p) => [`${p.projectId}|${p.id.toLowerCase()}`, p]))
  return base.map((p) => {
    const other = index.get(`${p.projectId}|${p.id.toLowerCase()}`)
    if (what === 'outdated') return { ...p, latest: other?.latest ?? null }
    return { ...p, vulnerabilities: other?.vulnerabilities ?? [] }
  })
}

// ------------------------------------------------------------------ Central Package Management

export function isCentrallyManaged(propsXml: string): boolean {
  const m = /<ManagePackageVersionsCentrally>\s*([^<]*?)\s*<\/ManagePackageVersionsCentrally>/i.exec(propsXml)
  return m ? m[1].toLowerCase() === 'true' : false
}

export function parseCentralVersions(propsXml: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const el of elements(propsXml, 'PackageVersion'))
    if (el.attrs.Include) out[el.attrs.Include] = el.attrs.Version ?? ''
  return out
}

/** Sets (or adds) `<PackageVersion Include="id" Version="version" />`, keeping the rest as is. */
export function setCentralVersion(propsXml: string, id: string, version: string): string {
  const re = /<PackageVersion\s[^>]*?\/?>/g
  let found = false
  const updated = propsXml.replace(re, (tag) => {
    const a = attrs(tag)
    if ((a.Include ?? '').toLowerCase() !== id.toLowerCase()) return tag
    found = true
    return /\bVersion\s*=\s*"[^"]*"/.test(tag)
      ? tag.replace(/\bVersion\s*=\s*"[^"]*"/, `Version="${encodeXml(version)}"`)
      : tag.replace(/\s*\/?>$/, ` Version="${encodeXml(version)}"$&`)
  })
  if (found) return updated
  const entry = `<PackageVersion Include="${encodeXml(id)}" Version="${encodeXml(version)}" />`
  // Into the ItemGroup that already holds PackageVersion items, matching its indentation.
  const last = [...propsXml.matchAll(/^([ \t]*)<PackageVersion\s[^>]*?\/?>[^\n]*\n?/gm)].pop()
  if (last && last.index !== undefined) {
    const at = last.index + last[0].length
    const nl = last[0].endsWith('\n') ? '' : '\n'
    return `${propsXml.slice(0, at)}${nl}${last[1]}${entry}\n${propsXml.slice(at)}`
  }
  return propsXml.replace(/<\/Project>\s*$/, `  <ItemGroup>\n    ${entry}\n  </ItemGroup>\n</Project>\n`)
}

// ------------------------------------------------------------------ versions

/** Orders NuGet versions: numeric parts first, then a release above its prereleases. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [main, pre = ''] = v.replace(/\+.*$/, '').split('-', 2) as [string, string?]
    return { nums: main.split('.').map((n) => Number(n) || 0), pre }
  }
  const x = split(a)
  const y = split(b)
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d) return d
  }
  if (!x.pre && y.pre) return 1
  if (x.pre && !y.pre) return -1
  return x.pre.localeCompare(y.pre, undefined, { numeric: true })
}

export const isPrerelease = (v: string): boolean => /-/.test(v.replace(/\+.*$/, ''))

// ------------------------------------------------------------------ v3 feeds (nuget.org and others)

export function serviceUrl(indexJson: unknown, type: string): string | null {
  const resources = (indexJson as { resources?: { '@id': string; '@type': string }[] }).resources ?? []
  return resources.find((r) => r['@type'] === type || r['@type'].startsWith(`${type}/`))?.['@id'] ?? null
}

export function parseSearch(json: unknown, source = 'nuget.org'): NugetSearchResult[] {
  const data = (json as { data?: Record<string, unknown>[] }).data ?? []
  return data.map((d) => ({
    id: String(d.id ?? ''),
    version: String(d.version ?? ''),
    description: String(d.description ?? '').slice(0, 400),
    authors: Array.isArray(d.authors) ? d.authors.join(', ') : String(d.authors ?? ''),
    totalDownloads: Number(d.totalDownloads ?? 0),
    verified: d.verified === true,
    projectUrl: typeof d.projectUrl === 'string' && d.projectUrl ? d.projectUrl : null,
    sources: [source]
  }))
}

// ------------------------------------------------------------------ NuGet.Config

export type ConfigSource = { name: string; url: string; protocolVersion: string | null }
export type ConfigCredential = { username: string | null; clearText: string | null; encrypted: string | null }
export type ParsedConfig = {
  /** `<packageSources>` in document order; null stands for `<clear />`. */
  sources: (ConfigSource | null)[]
  /** `<disabledPackageSources>` in document order; null stands for `<clear />`. */
  disabled: ({ name: string; disabled: boolean } | null)[]
  /** `<packageSourceCredentials>` by source name. */
  credentials: Record<string, ConfigCredential>
}

/** Element names in packageSourceCredentials are XML-encoded source names (`My_x0020_Feed`). */
const decodeName = (name: string) => name.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

function sectionOf(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${name}\\s*>)`, 'i').exec(xml)
  return m ? (m[1] ?? '') : null
}

/** The `<add>` and `<clear>` items of a config section, in order. */
function items(section: string | null): (Record<string, string> | null)[] {
  if (section === null) return []
  return [...section.matchAll(/<(add|clear)\b([^>]*?)\/?>/gi)].map((m) => (m[1].toLowerCase() === 'clear' ? null : attrs(m[2])))
}

export function parseNugetConfig(xml: string): ParsedConfig {
  const clean = xml.replace(/<!--[\s\S]*?-->/g, '')
  const sources = items(sectionOf(clean, 'packageSources'))
    .filter((a) => a === null || (a.key && a.value))
    .map((a) => (a ? { name: a.key, url: a.value, protocolVersion: a.protocolVersion ?? null } : null))
  const disabled = items(sectionOf(clean, 'disabledPackageSources'))
    .filter((a) => a === null || a.key)
    .map((a) => (a ? { name: a.key, disabled: (a.value ?? '').trim().toLowerCase() === 'true' } : null))
  const credentials: Record<string, ConfigCredential> = {}
  const creds = sectionOf(clean, 'packageSourceCredentials') ?? ''
  for (const m of creds.matchAll(/<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/g)) {
    const values: Record<string, string> = {}
    for (const a of items(m[2])) if (a?.key) values[a.key.toLowerCase()] = a.value ?? ''
    credentials[decodeName(m[1])] = {
      username: values.username ?? null,
      clearText: values.cleartextpassword ?? null,
      encrypted: values.password ?? null
    }
  }
  return { sources, disabled, credentials }
}

export type MergedSource = ConfigSource & {
  file: string
  enabled: boolean
  /** Credentials Orca Dot Net may send to `url`: null when there are none or they were withheld. */
  credential: ConfigCredential | null
  /** The config the credentials come from. */
  credentialFile: string | null
  /** Why stored credentials for this name are not used (another config points the name elsewhere). */
  credentialWithheld: string | null
}

/** Compares feed URLs the way a server sees them: scheme and host in any case, no trailing slash. */
export function sameFeedUrl(a: string, b: string): boolean {
  const norm = (u: string) => {
    try {
      return new URL(u.trim()).href.replace(/\/+$/, '')
    } catch {
      return u.trim().replace(/[\\/]+$/, '')
    }
  }
  return norm(a) === norm(b)
}

/**
 * The sources NuGet uses, from configs ordered closest first: a closer config overrides a source
 * of the same name, and its `<clear />` drops what the configs further away define.
 *
 * Credentials are bound to the URL their own config gives the source: credentials from a config
 * are used only when that same config defines the source with the URL that won the merge. So a
 * workspace (or parent) nuget.config that re-points a name the user's config holds credentials for
 * (`<add key="MyPrivateFeed" value="https://attacker.example/" />`) never receives them, and a
 * config holding credentials for a name it does not define itself lends them to nobody.
 */
export function mergeConfigs(configs: { file: string; parsed: ParsedConfig }[]): MergedSource[] {
  const sources = new Map<string, ConfigSource & { file: string }>()
  const disabled = new Map<string, boolean>()
  for (const { file, parsed } of [...configs].reverse()) {
    for (const s of parsed.sources) s ? sources.set(s.name.toLowerCase(), { ...s, file }) : sources.clear()
    for (const d of parsed.disabled) {
      if (!d) disabled.clear()
      else if (d.disabled) disabled.set(d.name.toLowerCase(), true)
      else disabled.delete(d.name.toLowerCase())
    }
  }
  return [...sources.entries()].map(([key, s]) => {
    let credential: ConfigCredential | null = null
    let credentialFile: string | null = null
    let credentialWithheld: string | null = null
    // Closest config first, as NuGet reads credentials.
    for (const { file, parsed } of configs) {
      const c = Object.entries(parsed.credentials).find(([name]) => name.toLowerCase() === key)?.[1]
      if (!c) continue
      const own = parsed.sources.filter((x): x is ConfigSource => !!x && x.name.toLowerCase() === key).pop()
      if (own && sameFeedUrl(own.url, s.url)) {
        credential = c
        credentialFile = file
        credentialWithheld = null
        break
      }
      credentialWithheld ??= own
        ? `The credentials in ${file} are for ${own.url}, but ${s.file} points ${s.name} at ${s.url}: Orca Dot Net does not send them there.`
        : `The credentials in ${file} are not sent: that config does not define ${s.name} itself (${s.file} points it at ${s.url}).`
    }
    return { ...s, enabled: !disabled.get(key), credential, credentialFile, credentialWithheld }
  })
}

/** Credentials only travel over HTTPS (plain HTTP only to this machine, for local test feeds). */
export function canSendCredentials(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.protocol === 'https:') return true
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase())
  } catch {
    return false
  }
}

/** Same scheme, host and port: where a feed's credentials may follow a resource `@id` of its service index. */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

/** A source name as an element name in `<packageSourceCredentials>` (like XmlConvert.EncodeLocalName). */
export function encodeCredentialName(name: string): string {
  let out = ''
  for (let i = 0; i < name.length; i++) {
    const ch = name[i]
    const valid = i === 0 ? /[A-Za-z_]/.test(ch) : /[A-Za-z0-9_.-]/.test(ch)
    // An underscore that would read as an escape (`_x0020_`) is escaped itself.
    const escapeLike = ch === '_' && /^_x[0-9A-Fa-f]{4}_/.test(name.slice(i))
    out += valid && !escapeLike ? ch : `_x${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`
  }
  return out
}

/**
 * Sets the credentials of `name` in `<packageSourceCredentials>` (replacing any it has there),
 * adding the section before `</configuration>` when missing; the XML is returned unchanged when it
 * has no `<configuration>`. `password` is NuGet's DPAPI ciphertext (Windows), `clearTextPassword`
 * the password itself (the only form dotnet reads on macOS and Linux).
 */
export function setSourceCredential(
  xml: string,
  name: string,
  credential: { username: string; password?: string; clearTextPassword?: string }
): string {
  const element = encodeCredentialName(name)
  // Line breaks and tabs as character references: an attribute would turn them into spaces.
  const value = (v: string) => encodeXml(v).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;')
  const values = [
    `<add key="Username" value="${value(credential.username)}" />`,
    credential.password !== undefined ? `<add key="Password" value="${value(credential.password)}" />` : null,
    credential.clearTextPassword !== undefined ? `<add key="ClearTextPassword" value="${value(credential.clearTextPassword)}" />` : null
  ].filter((v): v is string => !!v)
  const m = /([ \t]*)<packageSourceCredentials(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/packageSourceCredentials\s*>)/i.exec(xml)
  if (!m) {
    if (!/<\/configuration\s*>/i.test(xml)) return xml
    const indent = /^([ \t]*)<packageSources\b/im.exec(xml)?.[1] ?? '  '
    const step = indent || '  '
    const block = `${indent}<packageSourceCredentials>\n${indent}${step}<${element}>\n${values.map((v) => `${indent}${step}${step}${v}`).join('\n')}\n${indent}${step}</${element}>\n${indent}</packageSourceCredentials>\n`
    return xml.replace(/^([ \t]*)<\/configuration\s*>/im, (end) => `${block}${end}`)
  }
  const indent = m[1]
  const step = indent || '  '
  // Drop this source's element (in whatever spelling it was written), keep the others.
  const kept = (m[3] ?? '').replace(/[ \t]*<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>[ \t]*\r?\n?/g, (block, tag: string) =>
    decodeName(tag).toLowerCase() === name.toLowerCase() ? '' : block
  )
  const child = `${indent}${step}`
  const entry = `${child}<${element}>\n${values.map((v) => `${child}${step}${v}`).join('\n')}\n${child}</${element}>`
  const body = `${kept.replace(/\s*$/, '')}\n${entry}\n${indent}`
  return `${xml.slice(0, m.index)}${indent}<packageSourceCredentials${m[2] ?? ''}>${body}</packageSourceCredentials>${xml.slice(m.index + m[0].length)}`
}

/** Adds or removes `<add key="name" value="true" />` in `<disabledPackageSources>`, keeping the rest. */
export function setSourceDisabled(xml: string, name: string, disabled: boolean): string {
  const entry = `<add key="${encodeXml(name)}" value="true" />`
  const m = /([ \t]*)<disabledPackageSources(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/disabledPackageSources\s*>)/i.exec(xml)
  if (!m) {
    if (!disabled) return xml
    const indent = /^([ \t]*)<packageSources\b/im.exec(xml)?.[1] ?? '  '
    const block = `${indent}<disabledPackageSources>\n${indent}${indent || '  '}${entry}\n${indent}</disabledPackageSources>\n`
    if (!/<\/configuration\s*>/i.test(xml)) return xml
    return xml.replace(/^([ \t]*)<\/configuration\s*>/im, (end) => `${block}${end}`)
  }
  const indent = m[1]
  const kept = (m[3] ?? '').replace(/[ \t]*<add\b[^>]*?\/?>[ \t]*\r?\n?/gi, (tag) =>
    (attrs(tag.replace(/^\s*<add\b/i, '')).key ?? '').toLowerCase() === name.toLowerCase() ? '' : tag
  )
  const child = /^([ \t]*)<add\b/m.exec(kept)?.[1] ?? `${indent}${indent || '  '}`
  const body = `${kept.replace(/\s*$/, '')}${disabled ? `\n${child}${entry}` : ''}\n${indent}`
  return `${xml.slice(0, m.index)}${indent}<disabledPackageSources${m[2] ?? ''}>${body}</disabledPackageSources>${xml.slice(m.index + m[0].length)}`
}

/** A config for `dotnet nuget add source --configfile` to write into. */
export function emptyNugetConfig(withNugetOrg: boolean): string {
  const nugetOrg = withNugetOrg ? '\n    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />' : ''
  return `<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>${nugetOrg}\n  </packageSources>\n</configuration>\n`
}

/** `Serilog.4.2.0.nupkg` → Serilog 4.2.0. Symbol packages are not packages. */
export function parseNupkgName(file: string): { id: string; version: string } | null {
  if (/\.symbols\.nupkg$/i.test(file)) return null
  const m = /^(.+?)\.((?:\d+\.){1,3}\d+(?:-[0-9A-Za-z.-]+)?)\.nupkg$/i.exec(file)
  return m ? { id: m[1], version: m[2] } : null
}
