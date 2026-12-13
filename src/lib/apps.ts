// Running .NET apps: what each process is, which TCP ports it listens on, which workspace project it
// belongs to, and which processes to stop to end every instance of a project. Pure functions; the
// OS listing lives in proc.ts.
import type { DotnetApp, DotnetAppKind } from '../protocol.ts'

/** A process from the OS listing, before it is matched to projects and ports. */
export type RawProcess = {
  pid: number
  ppid: number
  name: string
  exe: string
  commandLine: string
  memory: number | null
  startedAt: number | null
}

export type KnownProject = { id: string; name: string; root: string }
export type OwnedRun = { pid: number; projectId: string }

const BUILD_SERVER = /MSBuild\.dll|VBCSCompiler|rzc\.dll|Razor\.Tools|--nodeReuse|\/nodemode:|-nodemode:/i
/** `dotnet run`, `dotnet watch` and the watch host: they exist to start an app, and stop with it. */
const LAUNCHER = /\bdotnet(\.exe)?"?\s+(run|watch)\b|dotnet-watch\.dll/i
/** Other SDK commands: they end on their own and are not app instances. */
const SDK =
  /\bdotnet(\.exe)?"?\s+(build|test|restore|publish|pack|clean|msbuild|format|new|add|remove|list|tool|nuget|ef|workload|sln|vstest|dev-certs|user-secrets|help|--info|--version|--list-sdks|--list-runtimes)\b|\bdotnet-ef\.dll|testhost(\.x86)?\.(exe|dll)|vstest\.console/i

export function classify(name: string, commandLine: string): DotnetAppKind {
  if (BUILD_SERVER.test(commandLine)) return 'build-server'
  if (LAUNCHER.test(commandLine)) return 'launcher'
  if (SDK.test(commandLine) || /^testhost/i.test(name)) return 'sdk'
  return 'app'
}

/** Listening TCP ports by pid, from `netstat -ano -p tcp` (and tcpv6) on Windows. */
export function parseNetstat(text: string): Map<number, number[]> {
  const out = new Map<number, Set<number>>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
    if (!m) continue
    const pid = Number(m[3])
    if (pid <= 0) continue
    if (!out.has(pid)) out.set(pid, new Set())
    out.get(pid)!.add(Number(m[2]))
  }
  return sortPorts(out)
}

/** Listening TCP ports by pid, from `lsof -nP -iTCP -sTCP:LISTEN -F pn`. */
export function parseLsof(text: string): Map<number, number[]> {
  const out = new Map<number, Set<number>>()
  let pid = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('p')) pid = Number(line.slice(1)) || 0
    else if (line.startsWith('n') && pid) {
      const m = /:(\d+)$/.exec(line)
      if (!m) continue
      if (!out.has(pid)) out.set(pid, new Set())
      out.get(pid)!.add(Number(m[1]))
    }
  }
  return sortPorts(out)
}

function sortPorts(map: Map<number, Set<number>>): Map<number, number[]> {
  return new Map([...map].map(([pid, ports]) => [pid, [...ports].sort((a, b) => a - b)]))
}

/** A path as compared on this OS: Windows paths are case-insensitive and take either slash. */
export function normPath(p: string, windows: boolean): string {
  return windows ? p.replace(/\//g, '\\').toLowerCase() : p
}

/** The folder of a project file, with a trailing separator so `Api` never matches `Api.Tests`. */
function projectDir(projectFile: string, windows: boolean): string {
  const file = normPath(projectFile, windows)
  const sepChar = windows ? '\\' : '/'
  return file.slice(0, file.lastIndexOf(sepChar) + 1)
}

/**
 * The project a process belongs to: its executable lives in the project's folder (bin/…), or its
 * command line names a file there (`dotnet run --project …`, `dotnet exec …\bin\…\App.dll`).
 * The deepest folder wins, for projects nested inside other projects' folders.
 */
export function matchProject(proc: Pick<RawProcess, 'exe' | 'commandLine'>, projects: KnownProject[], windows: boolean): KnownProject | null {
  const exe = normPath(proc.exe, windows)
  const cmd = normPath(proc.commandLine, windows)
  let best: KnownProject | null = null
  let bestLength = 0
  for (const p of projects) {
    const dir = projectDir(p.id, windows)
    if (dir.length <= 1 || dir.length <= bestLength) continue
    if ((exe && exe.startsWith(dir)) || cmd.includes(dir)) {
      best = p
      bestLength = dir.length
    }
  }
  return best
}

/** Turns the OS listing into the Running Apps rows: kind, ports, project and the run that owns it. */
export function annotateApps(
  raw: RawProcess[],
  ports: Map<number, number[]>,
  projects: KnownProject[],
  runs: OwnedRun[],
  windows: boolean
): DotnetApp[] {
  const children = new Map<number, RawProcess[]>()
  for (const p of raw) {
    if (!children.has(p.ppid)) children.set(p.ppid, [])
    children.get(p.ppid)!.push(p)
  }
  // Every process in a run's tree belongs to that run.
  const owner = new Map<number, string>()
  for (const run of runs) {
    const frontier = [run.pid]
    while (frontier.length) {
      const pid = frontier.pop()!
      if (owner.has(pid)) continue
      owner.set(pid, run.projectId)
      for (const c of children.get(pid) ?? []) frontier.push(c.pid)
    }
  }
  const apps: DotnetApp[] = raw.map((p) => {
    const project = matchProject(p, projects, windows)
    return {
      pid: p.pid,
      ppid: p.ppid,
      name: p.name,
      exe: p.exe,
      commandLine: p.commandLine,
      kind: classify(p.name, p.commandLine),
      ports: ports.get(p.pid) ?? [],
      memory: p.memory,
      startedAt: p.startedAt,
      projectId: project?.id ?? null,
      projectName: project?.name ?? null,
      root: project?.root ?? null,
      runProjectId: owner.get(p.pid) ?? null
    }
  })
  // A `dotnet run` started from the project folder names no path: it takes its app's project.
  const appByPid = new Map(apps.map((a) => [a.pid, a]))
  for (const a of apps) {
    if (a.projectId || a.kind !== 'launcher') continue
    const stack = [...(children.get(a.pid) ?? [])]
    while (stack.length) {
      const c = appByPid.get(stack.pop()!.pid)
      if (!c) continue
      if (c.projectId) {
        a.projectId = c.projectId
        a.projectName = c.projectName
        a.root = c.root
        break
      }
      stack.push(...(children.get(c.pid) ?? []))
    }
  }
  const rank: Record<DotnetAppKind, number> = { app: 0, launcher: 1, sdk: 2, 'build-server': 3 }
  return apps.sort(
    (a, b) =>
      rank[a.kind] - rank[b.kind] ||
      Number(!a.projectId) - Number(!b.projectId) ||
      (a.projectName ?? a.name).localeCompare(b.projectName ?? b.name) ||
      a.pid - b.pid
  )
}

/**
 * The pids to stop (each with its tree) to end every instance of `projectIds` (normalized ids):
 * each matching app or launcher, climbing to the topmost `dotnet run` / `dotnet watch` above it so
 * nothing restarts it. SDK commands and build servers are left alone.
 */
export function instanceRoots(apps: DotnetApp[], projectIds: Set<string>, windows: boolean, exclude: Set<number> = new Set()): number[] {
  const byPid = new Map(apps.map((a) => [a.pid, a]))
  const roots = new Set<number>()
  for (const a of apps) {
    if (!a.projectId || !projectIds.has(normPath(a.projectId, windows))) continue
    if (a.kind !== 'app' && a.kind !== 'launcher') continue
    let top = a
    const seen = new Set<number>([a.pid])
    for (let parent = byPid.get(top.ppid); parent && parent.kind === 'launcher' && !seen.has(parent.pid); parent = byPid.get(top.ppid)) {
      seen.add(parent.pid)
      top = parent
    }
    if (!exclude.has(top.pid)) roots.add(top.pid)
  }
  // A root inside another root's tree goes with it.
  return [...roots].filter((pid) => {
    for (let p = byPid.get(pid), guard = 0; p && guard < 64; p = byPid.get(p.ppid), guard++) if (p.pid !== pid && roots.has(p.pid)) return false
    return true
  })
}
