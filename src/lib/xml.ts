// Just enough XML for the files Orca Dot Net reads (TRX, Cobertura, Directory.Packages.props): the
// worker runs on Node, which has no DOMParser. Elements are found by regex, never evaluated.

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e] ?? m
  })
}

export function encodeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Attributes of a start tag (`<Name a="1" b='2'>`), decoded. */
export function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decodeXml(m[2] ?? m[3] ?? '')
  return out
}

export type XmlElement = { attrs: Record<string, string>; inner: string }

/** Every `<name …>…</name>` or `<name …/>`, non-nested elements of that name. */
export function elements(xml: string, name: string): XmlElement[] {
  const out: XmlElement[] = []
  const re = new RegExp(`<${name}(\\s[^>]*?)?(/>|>([\\s\\S]*?)</${name}>)`, 'g')
  for (const m of xml.matchAll(re)) out.push({ attrs: attrs(m[1] ?? ''), inner: m[3] ?? '' })
  return out
}

/** The decoded text of the first `<name>` inside `xml`, or null. */
export function text(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)
  if (!m) return null
  const raw = m[1].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
  return decodeXml(raw)
}
