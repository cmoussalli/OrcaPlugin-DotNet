// 13. Worktree-aware ports: every worktree of a repository gets a slot, and its apps listen on
// the launch profile's ports plus slot × step. Slot 0 (the main checkout) keeps the ports as they
// are written, so a single checkout behaves exactly as `dotnet run` would.

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\[::\]|\*|\+)$/i
const URL_PORT = /(\bhttps?:\/\/)([^/:;\s,"']+):(\d{1,5})/gi

/** Adds `offset` to the port of every local URL in `text` (one URL, or several split by `;`). */
export function shiftUrls(text: string, offset: number): string {
  if (!offset) return text
  return text.replace(URL_PORT, (m, scheme: string, host: string, port: string) => {
    if (!LOCAL_HOST.test(host)) return m
    const next = Number(port) + offset
    return next > 0 && next < 65536 ? `${scheme}${host}:${next}` : m
  })
}

/** Shifts the local URLs in environment values (Aspire's OTLP and resource service endpoints). */
export function shiftEnv(env: Record<string, string>, offset: number): Record<string, string> {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, shiftUrls(v, offset)]))
}

/** The ports of the local URLs in `text`, in order. */
export function portsOf(text: string): number[] {
  const out: number[] = []
  for (const m of text.matchAll(URL_PORT)) if (LOCAL_HOST.test(m[2])) out.push(Number(m[3]))
  return out
}

/** Splits a launch profile's `commandLineArgs` the way a shell would (quotes group words). */
export function splitArgs(text: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  let any = false
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      any = true
    } else if (/\s/.test(ch)) {
      if (cur || any) out.push(cur)
      cur = ''
      any = false
    } else cur += ch
  }
  if (cur || any) out.push(cur)
  return out
}

export type SlotWorkspace = { key: string; main: boolean }

/**
 * Gives each worktree of one repository a slot. The main checkout is 0; the others keep the slot
 * stored for them when it is still theirs alone, and otherwise take the smallest free one from 1.
 * Returns the slot of every sibling.
 */
export function assignSlots(siblings: SlotWorkspace[], stored: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  const taken = new Set<number>()
  // The main checkout is 0, whatever was stored.
  for (const s of siblings) if (s.main) out[s.key] = 0
  // Keep valid, unique stored slots first, in key order so the result does not depend on listing order.
  for (const s of [...siblings].filter((x) => !x.main).sort((a, b) => a.key.localeCompare(b.key))) {
    const slot = stored[s.key]
    if (Number.isInteger(slot) && slot > 0 && !taken.has(slot)) {
      out[s.key] = slot
      taken.add(slot)
    }
  }
  for (const s of [...siblings].sort((a, b) => a.key.localeCompare(b.key))) {
    if (s.main || out[s.key] !== undefined) continue
    let slot = 1
    while (taken.has(slot)) slot++
    out[s.key] = slot
    taken.add(slot)
  }
  return out
}
