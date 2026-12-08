// Finds solutions and projects under a workspace root and reads what the panel shows about them.
// The parsers are pure (strings in, data out) so tests cover them without a file system.
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type {
  Discovery,
  LaunchProfile,
  ProjectInfo,
  ProjectKind,
  SolutionInfo,
  WorkflowInfo
} from '../protocol.ts'
import { parseUserSecretsId } from './config.ts'
import { parseApplicationId } from './maui.ts'

const PROJECT_EXTENSIONS: Record<string, ProjectInfo['language']> = {
  '.csproj': 'csharp',
  '.fsproj': 'fsharp',
  '.vbproj': 'vb'
}
const SOLUTION_EXTENSIONS = new Set(['.sln', '.slnx'])
const SKIP_DIRS = new Set([
  'bin',
  'obj',
  'node_modules',
  'packages',
  'testresults',
  'artifacts',
  'dist',
  'wwwroot'
])
const MAX_DEPTH = 7
const MAX_DIRS = 6000

export type ProjectXmlFacts = {
  sdk: string
  targetFrameworks: string[]
  outputType: string
  isTestProject: boolean
  isAspireHost: boolean
  useMaui: boolean
  useDesktop: boolean
  packages: string[]
}

/** Every property value with this name, last one wins as MSBuild does. */
function lastProperty(xml: string, name: string): string | null {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`, 'gi')
  let value: string | null = null
  for (const match of xml.matchAll(re)) value = match[1].trim()
  return value
}

const isTrue = (value: string | null): boolean => value?.toLowerCase() === 'true'

/**
 * Target frameworks across every `<TargetFramework(s)>` element. MAUI projects build theirs in
 * steps (`$(TargetFrameworks);net9.0-windows10.0.19041.0` under an OS condition), so a value that
 * extends the list, or a conditional one, adds to it; an unconditional plain value replaces it.
 * Simple properties of the same file (`$(DotNetVersion)-android`) are filled in.
 */
export function parseTargetFrameworks(xml: string): string[] {
  const props = new Map<string, string>()
  for (const m of xml.matchAll(/<(\w+)>([^<$]*)<\/\1>/g)) props.set(m[1].toLowerCase(), m[2].trim())
  const expand = (v: string) => v.replace(/\$\((\w+)\)/g, (all, name: string) => (name.toLowerCase() === 'targetframeworks' ? all : props.get(name.toLowerCase()) ?? all))
  let list: string[] = []
  for (const m of xml.matchAll(/<(TargetFrameworks?)(\s[^>]*)?>([^<]*)<\/\1>/gi)) {
    const conditional = /\bCondition\s*=/i.test(m[2] ?? '')
    const value = expand(m[3].trim())
    const items = value.split(';').map((t) => t.trim()).filter((t) => t && !t.includes('$('))
    list = conditional || /\$\(TargetFrameworks\)/i.test(value) ? [...list, ...items.filter((t) => !list.includes(t))] : items
  }
  return list
}

export function parseProjectXml(rawXml: string): ProjectXmlFacts {
  const xml = rawXml.replace(/<!--[\s\S]*?-->/g, '')
  const sdks: string[] = []
  const projectSdk = /<Project\s[^>]*\bSdk\s*=\s*"([^"]+)"/i.exec(xml)
  if (projectSdk) sdks.push(...projectSdk[1].split(';'))
  for (const match of xml.matchAll(/<Sdk\s[^>]*\bName\s*=\s*"([^"]+)"/gi)) sdks.push(match[1])
  // `Aspire.AppHost.Sdk/9.0.0` names a version after the slash.
  const sdk = sdks.map((s) => s.split('/')[0].trim()).filter(Boolean).join(';')

  const targetFrameworks = parseTargetFrameworks(xml)

  const packages = [
    ...xml.matchAll(/<PackageReference\s[^>]*\bInclude\s*=\s*"([^"]+)"/gi)
  ].map((m) => m[1])

  const sdkLower = sdk.toLowerCase()
  // SDKs for apps default to Exe; plain Microsoft.NET.Sdk and Razor class libraries to Library.
  const outputType =
    lastProperty(xml, 'OutputType') ||
    (/microsoft\.net\.sdk\.(web|worker|blazorwebassembly)|aspire\.apphost\.sdk/.test(sdkLower)
      ? 'Exe'
      : 'Library')

  const pkgLower = packages.map((p) => p.toLowerCase())
  const isTestProject =
    isTrue(lastProperty(xml, 'IsTestProject')) ||
    sdkLower.includes('mstest.sdk') ||
    pkgLower.some((p) =>
      ['microsoft.net.test.sdk', 'xunit', 'xunit.v3', 'nunit', 'mstest.testframework', 'tunit'].includes(p)
    )

  return {
    sdk,
    targetFrameworks,
    outputType,
    isTestProject,
    isAspireHost: isTrue(lastProperty(xml, 'IsAspireHost')) || sdkLower.includes('aspire.apphost.sdk'),
    useMaui: isTrue(lastProperty(xml, 'UseMaui')),
    useDesktop: isTrue(lastProperty(xml, 'UseWPF')) || isTrue(lastProperty(xml, 'UseWindowsForms')),
    packages
  }
}

export function classifyProject(facts: ProjectXmlFacts, hasRazorApp: boolean): ProjectKind {
  const sdk = facts.sdk.toLowerCase()
  const pkgs = facts.packages.map((p) => p.toLowerCase())
  if (facts.isTestProject) return 'test'
  if (facts.isAspireHost) return 'aspire'
  if (facts.useMaui) return 'maui'
  if (sdk.includes('blazorwebassembly')) return 'blazor'
  if (sdk.includes('microsoft.net.sdk.web')) {
    if (hasRazorApp || pkgs.some((p) => p.startsWith('microsoft.aspnetcore.components.webassembly')))
      return 'blazor'
    return 'web'
  }
  if (sdk.includes('microsoft.net.sdk.worker')) return 'worker'
  if (facts.useDesktop) return 'desktop'
  const out = facts.outputType.toLowerCase()
  if (out === 'exe' || out === 'winexe') {
    if (pkgs.includes('microsoft.extensions.hosting') && !pkgs.some((p) => p.startsWith('microsoft.aspnetcore')))
      return 'worker'
    return 'console'
  }
  if (out === 'library') return 'library'
  return 'unknown'
}

/** `<ProjectReference Include="..\Core\Core.csproj" />` paths, as written. */
export function parseProjectReferences(xml: string): string[] {
  return [...xml.matchAll(/<ProjectReference\s[^>]*\bInclude\s*=\s*"([^"]+)"/gi)].map((m) => m[1]).filter((p) => !p.includes('$('))
}

/** launchSettings.json allows comments and trailing commas. */
export function parseLaunchSettings(text: string): LaunchProfile[] {
  const cleaned = text
    .replace(/^﻿/, '')
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '')
    .replace(/,(\s*[}\]])/g, '$1')
  let json: unknown
  try {
    json = JSON.parse(cleaned)
  } catch {
    return []
  }
  const profiles = (json as { profiles?: Record<string, Record<string, unknown>> }).profiles
  if (!profiles || typeof profiles !== 'object') return []
  return Object.entries(profiles).map(([name, p]) => {
    const env = (p.environmentVariables ?? {}) as Record<string, unknown>
    const environment = env.ASPNETCORE_ENVIRONMENT ?? env.DOTNET_ENVIRONMENT
    const commandName = typeof p.commandName === 'string' ? p.commandName : 'Project'
    // Optional fields are left out rather than set to undefined: Orca rejects answers with
    // undefined values ("answered with a non-JSON value").
    const profile: LaunchProfile = {
      name,
      commandName,
      environmentVariables: Object.fromEntries(
        Object.entries(env).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => [k, String(v)])
      ),
      runnable: commandName === 'Project'
    }
    if (typeof p.applicationUrl === 'string') profile.applicationUrl = p.applicationUrl
    if (typeof p.launchUrl === 'string' && p.launchUrl.trim()) profile.launchUrl = p.launchUrl.trim()
    if (typeof p.commandLineArgs === 'string' && p.commandLineArgs.trim()) profile.commandLineArgs = p.commandLineArgs
    if (typeof environment === 'string') profile.environment = environment
    return profile
  })
}

/** A project a solution lists: its path relative to the solution, as written (backslashes
 *  possible), and the solution folder it sits in ("" for the root, "src/api" when nested). */
export type SolutionEntry = { path: string; folder: string }

const isProjectPath = (p: string): boolean => /\.(cs|fs|vb)proj$/i.test(p)
const SOLUTION_FOLDER_TYPE = '2150E333-8FDC-42A3-9474-1A3956D46DE8'

export function parseSln(text: string): SolutionEntry[] {
  const items: { type: string; name: string; path: string; guid: string }[] = []
  for (const m of text.matchAll(/^Project\("\{([^}]+)\}"\)\s*=\s*"([^"]*)",\s*"([^"]+)",\s*"\{([^}]+)\}"/gm))
    items.push({ type: m[1].toUpperCase(), name: m[2], path: m[3], guid: m[4].toUpperCase() })
  // NestedProjects: {child} = {parent}, where parents are solution folders.
  const parent = new Map<string, string>()
  const nested = /GlobalSection\(NestedProjects\)[^\n]*\n([\s\S]*?)EndGlobalSection/.exec(text)
  if (nested)
    for (const m of nested[1].matchAll(/\{([^}]+)\}\s*=\s*\{([^}]+)\}/g)) parent.set(m[1].toUpperCase(), m[2].toUpperCase())
  const folderName = new Map(items.filter((i) => i.type === SOLUTION_FOLDER_TYPE).map((i) => [i.guid, i.name]))
  const folderOf = (guid: string): string => {
    const names: string[] = []
    for (let p = parent.get(guid), guard = 0; p && guard < 32; p = parent.get(p), guard++) {
      const name = folderName.get(p)
      if (name) names.unshift(name)
    }
    return names.join('/')
  }
  return items.filter((i) => isProjectPath(i.path)).map((i) => ({ path: i.path, folder: folderOf(i.guid) }))
}

export function parseSlnx(text: string): SolutionEntry[] {
  const out: SolutionEntry[] = []
  // Folders are flat in .slnx (`/src/api/` names its own path) and hold Project elements.
  let rest = text
  for (const m of text.matchAll(/<Folder\s[^>]*\bName\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/Folder>/gi)) {
    const folder = m[1].replace(/^\/+|\/+$/g, '')
    for (const p of m[2].matchAll(/<Project\s[^>]*\bPath\s*=\s*"([^"]+)"/gi))
      if (isProjectPath(p[1])) out.push({ path: p[1], folder })
    rest = rest.replace(m[0], '')
  }
  for (const p of rest.matchAll(/<Project\s[^>]*\bPath\s*=\s*"([^"]+)"/gi))
    if (isProjectPath(p[1])) out.push({ path: p[1], folder: '' })
  return out
}

/**
 * Solution Items: files a solution lists that are not projects (README, Directory.Build.props,
 * workflow files…), with the solution folder that holds them. `.slnx` writes `<File Path>`;
 * `.sln` a `ProjectSection(SolutionItems)` inside a solution folder.
 */
export function parseSolutionItems(text: string, slnx: boolean): SolutionEntry[] {
  const out: SolutionEntry[] = []
  if (slnx) {
    let rest = text
    for (const m of text.matchAll(/<Folder\s[^>]*\bName\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/Folder>/gi)) {
      const folder = m[1].replace(/^\/+|\/+$/g, '')
      for (const f of m[2].matchAll(/<File\s[^>]*\bPath\s*=\s*"([^"]+)"/gi)) out.push({ path: f[1], folder })
      rest = rest.replace(m[0], '')
    }
    for (const f of rest.matchAll(/<File\s[^>]*\bPath\s*=\s*"([^"]+)"/gi)) out.push({ path: f[1], folder: '' })
    return out
  }
  const folders = new Map<string, string>()
  const parent = new Map<string, string>()
  const nested = /GlobalSection\(NestedProjects\)[^\n]*\n([\s\S]*?)EndGlobalSection/.exec(text)
  if (nested)
    for (const m of nested[1].matchAll(/\{([^}]+)\}\s*=\s*\{([^}]+)\}/g)) parent.set(m[1].toUpperCase(), m[2].toUpperCase())
  const blocks = [...text.matchAll(/^Project\("\{([^}]+)\}"\)\s*=\s*"([^"]*)",\s*"[^"]*",\s*"\{([^}]+)\}"\s*\r?\n([\s\S]*?)^EndProject\b/gm)]
  for (const b of blocks) if (b[1].toUpperCase() === SOLUTION_FOLDER_TYPE) folders.set(b[3].toUpperCase(), b[2])
  const pathOf = (guid: string): string => {
    const names: string[] = []
    for (let g: string | undefined = guid, guard = 0; g && guard < 32; g = parent.get(g), guard++) {
      const name = folders.get(g)
      if (name) names.unshift(name)
    }
    return names.join('/')
  }
  for (const b of blocks) {
    const section = /ProjectSection\(SolutionItems\)[^\n]*\n([\s\S]*?)EndProjectSection/.exec(b[4])
    if (!section) continue
    const folder = pathOf(b[3].toUpperCase())
    for (const line of section[1].split(/\r?\n/)) {
      const m = /^\s*(.+?)\s*=\s*(.+?)\s*$/.exec(line)
      if (m) out.push({ path: m[1], folder })
    }
  }
  return out
}

/** A workflow's `name:` (its title in GitHub), or null. */
export function workflowName(yaml: string): string | null {
  const m = /^name:\s*(.+?)\s*$/m.exec(yaml)
  return m ? m[1].replace(/^["']|["']$/g, '') : null
}

const toPosix = (p: string): string => p.split(path.sep).join('/')
const fromSolutionPath = (p: string): string => p.replace(/[\\/]/g, path.sep)

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

type Found = { solutions: string[]; projects: string[]; truncated: boolean }

async function walk(root: string): Promise<Found> {
  const found: Found = { solutions: [], projects: [], truncated: false }
  let visited = 0
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
  while (queue.length) {
    const { dir, depth } = queue.shift()!
    if (++visited > MAX_DIRS) {
      found.truncated = true
      break
    }
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        const lower = entry.name.toLowerCase()
        if (depth < MAX_DEPTH && !entry.name.startsWith('.') && !SKIP_DIRS.has(lower))
          queue.push({ dir: full, depth: depth + 1 })
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (SOLUTION_EXTENSIONS.has(ext)) found.solutions.push(full)
        else if (ext in PROJECT_EXTENSIONS) found.projects.push(full)
      }
    }
  }
  return found
}

export async function readProject(file: string, root: string): Promise<ProjectInfo> {
  const xml = await readFile(file, 'utf8')
  const facts = parseProjectXml(xml)
  const dir = path.dirname(file)
  const hasRazorApp =
    (await exists(path.join(dir, 'Components', 'App.razor'))) || (await exists(path.join(dir, 'App.razor')))
  const kind = classifyProject(facts, hasRazorApp)
  let launchProfiles: LaunchProfile[] = []
  try {
    launchProfiles = parseLaunchSettings(await readFile(path.join(dir, 'Properties', 'launchSettings.json'), 'utf8'))
  } catch {
    // No launch settings: dotnet run uses defaults.
  }
  const ext = path.extname(file).toLowerCase()
  const applicationId = kind === 'maui' ? parseApplicationId(xml) : null
  return {
    ...(applicationId ? { applicationId } : {}),
    id: file,
    name: path.basename(file, path.extname(file)),
    relPath: toPosix(path.relative(root, file)),
    language: PROJECT_EXTENSIONS[ext] ?? 'csharp',
    kind,
    sdk: facts.sdk,
    targetFrameworks: facts.targetFrameworks,
    outputType: facts.outputType,
    launchProfiles,
    runnable: !['library', 'test', 'unknown'].includes(kind),
    packages: facts.packages,
    userSecretsId: parseUserSecretsId(xml),
    projectReferences: parseProjectReferences(xml).map((r) => path.resolve(dir, fromSolutionPath(r)))
  }
}

const sameFile = (a: string, b: string): boolean =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b

export async function discover(
  root: string,
  workspace: { id: string | null; name: string }
): Promise<Discovery> {
  const warnings: string[] = []
  const found = await walk(root)
  if (found.truncated) warnings.push(`Stopped scanning after ${MAX_DIRS} folders; some projects may be missing.`)

  const projectFiles = [...found.projects]
  const solutions: SolutionInfo[] = []
  for (const sln of found.solutions.sort()) {
    let listed: SolutionEntry[] = []
    let items: SolutionEntry[] = []
    try {
      const text = await readFile(sln, 'utf8')
      const slnx = sln.toLowerCase().endsWith('.slnx')
      listed = slnx ? parseSlnx(text) : parseSln(text)
      items = parseSolutionItems(text, slnx)
    } catch (error) {
      warnings.push(`Could not read ${path.basename(sln)}: ${(error as Error).message}`)
    }
    const ids: string[] = []
    const folders: Record<string, string> = {}
    for (const { path: rel, folder } of listed) {
      const abs = path.resolve(path.dirname(sln), fromSolutionPath(rel))
      let id = projectFiles.find((p) => sameFile(p, abs))
      if (!id && (await exists(abs))) {
        projectFiles.push(abs)
        id = abs
      }
      if (!id) {
        warnings.push(`${path.basename(sln)} lists a missing project: ${rel}`)
        continue
      }
      ids.push(id)
      if (folder) folders[id] = folder
    }
    solutions.push({
      id: sln,
      name: path.basename(sln),
      relPath: toPosix(path.relative(root, sln)),
      projectIds: ids,
      folders,
      items: items.map((i) => ({ file: path.resolve(path.dirname(sln), fromSolutionPath(i.path)), folder: i.folder }))
    })
  }

  // GitHub Actions workflows of the repository.
  const workflows: WorkflowInfo[] = []
  const wfDir = path.join(root, '.github', 'workflows')
  try {
    for (const name of (await readdir(wfDir)).filter((n) => /\.ya?ml$/i.test(n)).sort()) {
      const file = path.join(wfDir, name)
      let title: string | null = null
      try {
        title = workflowName(await readFile(file, 'utf8'))
      } catch {
        // Listed without its title.
      }
      workflows.push({ file, relPath: toPosix(path.relative(root, file)), name: title })
    }
  } catch {
    // No workflows.
  }

  const projects: ProjectInfo[] = []
  for (const file of projectFiles) {
    try {
      projects.push(await readProject(file, root))
    } catch (error) {
      warnings.push(`Could not read ${path.basename(file)}: ${(error as Error).message}`)
    }
  }
  projects.sort((a, b) => a.relPath.localeCompare(b.relPath))
  const inSolution = new Set(solutions.flatMap((s) => s.projectIds))

  return {
    root,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    solutions,
    projects,
    looseProjectIds: projects.filter((p) => !inSolution.has(p.id)).map((p) => p.id),
    workflows,
    scannedAt: Date.now(),
    warnings
  }
}
