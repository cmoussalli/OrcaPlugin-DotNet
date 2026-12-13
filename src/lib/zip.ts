// A small zip writer for the packages Orca Dot Net deploys to Azure (zip deploy). Deflate comes from
// Node's zlib; no zip64, so each file and the whole archive stay under 4 GB.
import zlib from 'node:zlib'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export type ZipEntry = {
  /** Path inside the archive, with forward slashes. */
  name: string
  data: Uint8Array
  mtime?: Date
  /** Unix permissions (0o755 for an executable); 0o644 when left out. */
  mode?: number
}

function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear())
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  }
}

const LIMIT = 0xfffffffe

export function zip(entries: ZipEntry[]): Uint8Array {
  if (entries.length > 0xffff) throw new Error(`Too many files for a zip package (${entries.length}).`)
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const e of entries) {
    const name = enc.encode(e.name.replace(/\\/g, '/'))
    const crc = crc32(e.data)
    const deflated = zlib.deflateRawSync(e.data)
    const stored = deflated.length >= e.data.length
    const body = stored ? e.data : deflated
    const method = stored ? 0 : 8
    if (e.data.length > LIMIT || offset + 30 + name.length + body.length > LIMIT) throw new Error(`${e.name} makes the package larger than 4 GB.`)
    const { time, date } = dosTime(e.mtime ?? new Date())

    const local = new Uint8Array(30 + name.length)
    const l = new DataView(local.buffer)
    l.setUint32(0, 0x04034b50, true)
    l.setUint16(4, 20, true)
    l.setUint16(6, 0x0800, true) // names are UTF-8
    l.setUint16(8, method, true)
    l.setUint16(10, time, true)
    l.setUint16(12, date, true)
    l.setUint32(14, crc, true)
    l.setUint32(18, body.length, true)
    l.setUint32(22, e.data.length, true)
    l.setUint16(26, name.length, true)
    l.setUint16(28, 0, true)
    local.set(name, 30)

    const entry = new Uint8Array(46 + name.length)
    const c = new DataView(entry.buffer)
    c.setUint32(0, 0x02014b50, true)
    c.setUint16(4, (3 << 8) | 20, true) // made by Unix, so the permissions below count
    c.setUint16(6, 20, true)
    c.setUint16(8, 0x0800, true)
    c.setUint16(10, method, true)
    c.setUint16(12, time, true)
    c.setUint16(14, date, true)
    c.setUint32(16, crc, true)
    c.setUint32(20, body.length, true)
    c.setUint32(24, e.data.length, true)
    c.setUint16(28, name.length, true)
    c.setUint32(38, ((0o100000 | (e.mode ?? 0o644)) << 16) >>> 0, true)
    c.setUint32(42, offset, true)
    entry.set(name, 46)

    parts.push(local, body)
    central.push(entry)
    offset += local.length + body.length
  }
  const size = central.reduce((n, x) => n + x.length, 0)
  const end = new Uint8Array(22)
  const v = new DataView(end.buffer)
  v.setUint32(0, 0x06054b50, true)
  v.setUint16(8, entries.length, true)
  v.setUint16(10, entries.length, true)
  v.setUint32(12, size, true)
  v.setUint32(16, offset, true)
  return Buffer.concat([...parts, ...central, end])
}

/** The entries of a zip this writer made: name, size and data (for tests and checks). */
export function unzip(archive: Uint8Array): { name: string; data: Uint8Array; mode: number }[] {
  const v = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  let eocd = archive.length - 22
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06054b50) eocd--
  if (eocd < 0) throw new Error('Not a zip file.')
  const count = v.getUint16(eocd + 10, true)
  let p = v.getUint32(eocd + 16, true)
  const dec = new TextDecoder()
  const out: { name: string; data: Uint8Array; mode: number }[] = []
  for (let i = 0; i < count; i++) {
    const method = v.getUint16(p + 10, true)
    const csize = v.getUint32(p + 20, true)
    const nameLen = v.getUint16(p + 28, true)
    const extraLen = v.getUint16(p + 30, true)
    const commentLen = v.getUint16(p + 32, true)
    const mode = (v.getUint32(p + 38, true) >>> 16) & 0o7777
    const at = v.getUint32(p + 42, true)
    const name = dec.decode(archive.subarray(p + 46, p + 46 + nameLen))
    const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true)
    const body = archive.subarray(start, start + csize)
    out.push({ name, data: method === 8 ? zlib.inflateRawSync(body) : body, mode })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}
