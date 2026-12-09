// The panel runs in a browser frame, which cannot load node: modules: one such import anywhere in
// the panel's import graph stops the whole panel from loading. Run by `orca plugin test .`.
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'

const entry = fileURLToPath(new URL('./main.ts', import.meta.url))

/** Value imports and re-exports of a module (type-only ones are erased, so they never load). */
function specifiers(source: string): string[] {
  const out: string[] = []
  const re = /^\s*(import|export)\s+(type\s+)?([^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm
  for (let m = re.exec(source); m; m = re.exec(source)) if (!m[2]) out.push(m[4])
  for (const m of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1])
  return out
}

/** The file an import points at: as written, or with the extension or index file left out. */
async function resolve(target: string): Promise<string> {
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts')]) {
    try {
      if ((await stat(candidate)).isFile()) return candidate
    } catch {
      // try the next one
    }
  }
  throw new Error(`cannot resolve ${target}`)
}

test('the panel imports no node: modules, directly or through the files it imports', async () => {
  const seen = new Set<string>()
  const offenders: string[] = []
  const visit = async (file: string, chain: string[]): Promise<void> => {
    if (seen.has(file)) return
    seen.add(file)
    for (const spec of specifiers(await readFile(file, 'utf8'))) {
      if (spec.startsWith('node:')) offenders.push(`${[...chain, file].map((f) => path.relative(path.dirname(entry), f)).join(' → ')} imports ${spec}`)
      else if (spec.startsWith('.')) await visit(await resolve(path.resolve(path.dirname(file), spec)), [...chain, file])
    }
  }
  await visit(entry, [])
  assert.ok(seen.size > 5, `walked only ${seen.size} files`)
  assert.deepEqual(offenders, [])
})
