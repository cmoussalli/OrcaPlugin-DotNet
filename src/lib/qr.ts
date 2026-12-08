// A small QR code encoder (ISO/IEC 18004): byte mode, error correction level M, versions 1–10
// (up to 213 bytes). Enough for the `WIFI:T:ADB;…` text of Android's "Pair device with QR code".
// Pure, so the panel draws it and tests check it without a scanner.

/** EC codewords per block and number of blocks at level M, by version (index 0 unused). */
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26]
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5]
const MAX_VERSION = 10
/** Level M in the format information. */
const ECL_BITS = 0

/** Modules that carry data or EC after the function patterns are drawn. */
function rawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64
  if (ver >= 2) {
    const align = Math.floor(ver / 7) + 2
    result -= (25 * align - 10) * align - 55
    if (ver >= 7) result -= 36
  }
  return result
}

const dataCodewords = (ver: number): number => Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ver] * BLOCKS[ver]

// GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1.
function gfMul(x: number, y: number): number {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z & 0xff
}

function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j], root)
      if (j + 1 < degree) result[j] ^= result[j + 1]
    }
    root = gfMul(root, 0x02)
  }
  return result
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = divisor.map(() => 0)
  for (const b of data) {
    const factor = b ^ (result.shift() as number)
    result.push(0)
    divisor.forEach((coef, i) => (result[i] ^= gfMul(coef, factor)))
  }
  return result
}

function utf8(text: string): number[] {
  return [...new TextEncoder().encode(text)]
}

/** Data codewords: byte mode header, the bytes, terminator and padding. */
function encodeData(bytes: number[], ver: number): number[] {
  const bits: number[] = []
  const put = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  put(0b0100, 4)
  put(bytes.length, ver <= 9 ? 8 : 16)
  for (const b of bytes) put(b, 8)
  const capacity = dataCodewords(ver) * 8
  put(0, Math.min(4, capacity - bits.length))
  put(0, (8 - (bits.length % 8)) % 8)
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8)
  const out: number[] = []
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0))
  return out
}

/** Splits into blocks, adds Reed–Solomon EC to each, and interleaves them. */
function addEcAndInterleave(data: number[], ver: number): number[] {
  const numBlocks = BLOCKS[ver]
  const eccLen = ECC_PER_BLOCK[ver]
  const rawCodewords = Math.floor(rawDataModules(ver) / 8)
  const numShort = numBlocks - (rawCodewords % numBlocks)
  const shortLen = Math.floor(rawCodewords / numBlocks)
  const divisor = rsDivisor(eccLen)
  const blocks: number[][] = []
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1))
    k += dat.length
    const ecc = rsRemainder(dat, divisor)
    // Short blocks get a placeholder so every block has the same length while interleaving.
    if (i < numShort) dat.push(-1)
    blocks.push([...dat, ...ecc])
  }
  const out: number[] = []
  for (let i = 0; i < blocks[0].length; i++)
    blocks.forEach((block, j) => {
      if (i !== shortLen - eccLen || j >= numShort) out.push(block[i])
    })
  return out
}

type Grid = { size: number; dark: boolean[][]; fn: boolean[][] }

function setFn(g: Grid, x: number, y: number, dark: boolean): void {
  g.dark[y][x] = dark
  g.fn[y][x] = true
}

function alignmentPositions(ver: number, size: number): number[] {
  if (ver === 1) return []
  const count = Math.floor(ver / 7) + 2
  const step = Math.ceil((ver * 4 + 4) / (count * 2 - 2)) * 2
  const result = [6]
  for (let pos = size - 7; result.length < count; pos -= step) result.splice(1, 0, pos)
  return result
}

function drawFormat(g: Grid, mask: number): void {
  const data = (ECL_BITS << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const bits = ((data << 10) | rem) ^ 0x5412
  const bit = (i: number) => ((bits >>> i) & 1) !== 0
  const n = g.size
  for (let i = 0; i <= 5; i++) setFn(g, 8, i, bit(i))
  setFn(g, 8, 7, bit(6))
  setFn(g, 8, 8, bit(7))
  setFn(g, 7, 8, bit(8))
  for (let i = 9; i < 15; i++) setFn(g, 14 - i, 8, bit(i))
  for (let i = 0; i < 8; i++) setFn(g, n - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) setFn(g, 8, n - 15 + i, bit(i))
  setFn(g, 8, n - 8, true)
}

function drawVersion(g: Grid, ver: number): void {
  if (ver < 7) return
  let rem = ver
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
  const bits = (ver << 12) | rem
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0
    const a = g.size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    setFn(g, a, b, dark)
    setFn(g, b, a, dark)
  }
}

function drawFunctionPatterns(g: Grid, ver: number): void {
  const n = g.size
  for (let i = 0; i < n; i++) {
    setFn(g, 6, i, i % 2 === 0)
    setFn(g, i, 6, i % 2 === 0)
  }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]])
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx
        const y = cy + dy
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        if (x >= 0 && x < n && y >= 0 && y < n) setFn(g, x, y, dist !== 2 && dist !== 4)
      }
  const pos = alignmentPositions(ver, n)
  const last = pos.length - 1
  pos.forEach((x, i) =>
    pos.forEach((y, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(g, x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
    })
  )
  drawFormat(g, 0)
  drawVersion(g, ver)
}

function drawCodewords(g: Grid, codewords: number[]): void {
  const n = g.size
  let i = 0
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < n; vert++)
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? n - 1 - vert : vert
        if (!g.fn[y][x] && i < codewords.length * 8) {
          g.dark[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0
          i++
        }
      }
  }
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
]

function applyMask(g: Grid, mask: number): void {
  const f = MASKS[mask]
  for (let y = 0; y < g.size; y++) for (let x = 0; x < g.size; x++) if (!g.fn[y][x] && f(x, y)) g.dark[y][x] = !g.dark[y][x]
}

/** The standard penalty score; the mask with the lowest one is used. */
function penalty(g: Grid): number {
  const n = g.size
  const d = g.dark
  let score = 0
  const runs = (get: (i: number, j: number) => boolean) => {
    for (let i = 0; i < n; i++) {
      let run = 1
      let line = ''
      for (let j = 0; j < n; j++) {
        line += get(i, j) ? '1' : '0'
        if (j > 0 && get(i, j) === get(i, j - 1)) {
          run++
          if (run === 5) score += 3
          else if (run > 5) score++
        } else run = 1
      }
      // Finder-like patterns 1011101 with four light modules on either side.
      const padded = `0000${line}0000`
      for (let k = padded.indexOf('10111010000'); k >= 0; k = padded.indexOf('10111010000', k + 1)) score += 40
      for (let k = padded.indexOf('00001011101'); k >= 0; k = padded.indexOf('00001011101', k + 1)) score += 40
    }
  }
  runs((i, j) => d[i][j])
  runs((i, j) => d[j][i])
  for (let y = 0; y < n - 1; y++)
    for (let x = 0; x < n - 1; x++) {
      const c = d[y][x]
      if (c === d[y][x + 1] && c === d[y + 1][x] && c === d[y + 1][x + 1]) score += 3
    }
  const darkCount = d.reduce((sum, row) => sum + row.filter(Boolean).length, 0)
  const total = n * n
  score += (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10
  return score
}

/** The smallest version (1–10) whose level-M capacity holds `length` bytes. */
export function qrVersionFor(length: number): number | null {
  for (let ver = 1; ver <= MAX_VERSION; ver++) {
    const header = 4 + (ver <= 9 ? 8 : 16)
    if (header + length * 8 <= dataCodewords(ver) * 8) return ver
  }
  return null
}

/**
 * The QR code of `text` as rows of modules (true = dark), without the quiet zone.
 * Fails on text over 213 bytes (version 10).
 */
export function qrEncode(text: string, forceMask?: number): boolean[][] {
  const bytes = utf8(text)
  const ver = qrVersionFor(bytes.length)
  if (!ver) throw new Error(`Too long for a QR code here: ${bytes.length} bytes.`)
  const size = ver * 4 + 17
  const blank = (): Grid => ({
    size,
    dark: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    fn: Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  })
  const base = blank()
  drawFunctionPatterns(base, ver)
  drawCodewords(base, addEcAndInterleave(encodeData(bytes, ver), ver))
  let best: { grid: Grid; score: number } | null = null
  for (let mask = 0; mask < 8; mask++) {
    if (forceMask !== undefined && mask !== forceMask) continue
    const g: Grid = { size, dark: base.dark.map((r) => [...r]), fn: base.fn }
    applyMask(g, mask)
    drawFormat(g, mask)
    const score = penalty(g)
    if (!best || score < best.score) best = { grid: g, score }
  }
  return best!.grid.dark
}

/** An SVG path (one `M x y h1 v1 h-1 z` square per dark module) for a QR matrix with a quiet zone. */
export function qrPath(modules: boolean[][], quiet = 4): string {
  let d = ''
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z`
    })
  )
  return d
}
