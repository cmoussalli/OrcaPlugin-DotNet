// Environment and configuration files: `dotnet --list-sdks/--list-runtimes`, global.json,
// `dotnet dev-certs https --check`, launchSettings.json environment variables and user secrets.
// Pure: strings in, data (or new file text) out.
import type { DevCertState } from '../protocol.ts'

/** "10.0.404 [C:\Program Files\dotnet\sdk]" lines. */
export function parseListSdks(output: string): { version: string; path: string }[] {
  const out: { version: string; path: string }[] = []
  for (const m of output.matchAll(/^\s*(\S+)\s+\[(.+)\]\s*$/gm)) out.push({ version: m[1], path: m[2] })
  return out
}

/** "Microsoft.NETCore.App 10.0.15 [C:\Program Files\dotnet\shared\Microsoft.NETCore.App]" lines. */
export function parseListRuntimes(output: string): { name: string; version: string; path: string }[] {
  const out: { name: string; version: string; path: string }[] = []
  for (const m of output.matchAll(/^\s*(\S+)\s+(\S+)\s+\[(.+)\]\s*$/gm)) out.push({ name: m[1], version: m[2], path: m[3] })
  return out
}

/** JSON that tolerates comments and trailing commas (launchSettings.json, global.json). */
export function parseLooseJson(text: string): unknown {
  const cleaned = text
    .replace(/^\uFEFF/, '')
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '')
    .replace(/,(\s*[}\]])/g, '$1')
  return JSON.parse(cleaned)
}

export function parseGlobalJson(text: string): { sdkVersion: string | null; rollForward: string | null; allowPrerelease: boolean | null } {
  let json: { sdk?: { version?: unknown; rollForward?: unknown; allowPrerelease?: unknown } }
  try {
    json = parseLooseJson(text) as typeof json
  } catch {
    return { sdkVersion: null, rollForward: null, allowPrerelease: null }
  }
  const sdk = json?.sdk ?? {}
  return {
    sdkVersion: typeof sdk.version === 'string' ? sdk.version : null,
    rollForward: typeof sdk.rollForward === 'string' ? sdk.rollForward : null,
    allowPrerelease: typeof sdk.allowPrerelease === 'boolean' ? sdk.allowPrerelease : null
  }
}

/**
 * global.json with its `sdk` section set (or removed when `version` is null). Other sections
 * (msbuild-sdks, test) stay. Comments do not survive a rewrite.
 */
export function updateGlobalJson(existing: string | null, version: string | null, rollForward?: string): string | null {
  let json: Record<string, unknown> = {}
  if (existing) {
    try {
      json = (parseLooseJson(existing) as Record<string, unknown>) ?? {}
    } catch {
      json = {}
    }
  }
  if (version === null) {
    delete json.sdk
    return Object.keys(json).length ? `${JSON.stringify(json, null, 2)}\n` : null
  }
  const sdk: Record<string, unknown> = { ...((json.sdk as Record<string, unknown>) ?? {}), version }
  if (rollForward) sdk.rollForward = rollForward
  json = { ...json, sdk }
  return `${JSON.stringify(json, null, 2)}\n`
}

/** Reads `dotnet dev-certs https --check --trust` (exit code and text). */
export function devCertState(code: number, output: string): { state: DevCertState; detail: string } {
  const text = output.trim()
  const first = text.split(/\r?\n/).find((l) => l.trim()) ?? ''
  if (/A trusted certificate was found/i.test(text)) return { state: 'trusted', detail: first }
  if (/not trusted|none of them is trusted|untrusted/i.test(text)) return { state: 'untrusted', detail: first }
  if (/No valid certificate found/i.test(text)) return { state: 'missing', detail: first }
  if (code === 0 && /certificate was found/i.test(text)) return { state: 'trusted', detail: first }
  return { state: 'unknown', detail: first || `dotnet dev-certs exited with code ${code}.` }
}

// ------------------------------------------------------------------ launchSettings.json

/**
 * launchSettings.json with one profile's `environmentVariables` replaced. Keeps the key order and
 * every other property; writes 2-space JSON (comments do not survive), and keeps a BOM if there was one.
 */
export function setProfileEnvironment(text: string, profile: string, variables: Record<string, string>): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const json = parseLooseJson(text) as { profiles?: Record<string, Record<string, unknown>> }
  const target = json?.profiles?.[profile]
  if (!target) throw new Error(`No launch profile named "${profile}".`)
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(variables)) if (k.trim()) clean[k.trim()] = String(v)
  if (Object.keys(clean).length) target.environmentVariables = clean
  else delete target.environmentVariables
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return bom + JSON.stringify(json, null, 2).replace(/\n/g, eol) + eol
}

// ------------------------------------------------------------------ user secrets

/** secrets.json flattened with ':' separators, as `dotnet user-secrets list` prints it. */
export function flattenSecrets(value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flattenSecrets(v, prefix ? `${prefix}:${k}` : k, out)
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => flattenSecrets(v, prefix ? `${prefix}:${i}` : String(i), out))
  } else if (prefix) out[prefix] = value === null || value === undefined ? '' : String(value)
  return out
}

export function parseUserSecretsId(projectXml: string): string | null {
  const m = /<UserSecretsId>\s*([^<]+?)\s*<\/UserSecretsId>/i.exec(projectXml)
  return m ? m[1] : null
}
