// OS process helpers: start dotnet, stop a process tree, list processes and port owners.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import type { OsProcess } from '../protocol.ts'

export const isWindows = process.platform === 'win32'

/** Reads a variable the way Windows does: names are case-insensitive there (`Path`, `PATH`). */
function getEnv(env: Record<string, string | undefined>, name: string): string | undefined {
  if (!isWindows) return env[name] || undefined
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? env[key] || undefined : undefined
}

/**
 * Orca starts plugin workers with a trimmed environment that can lack the user's folders.
 * NuGet restore then fails with "Value cannot be null. (Parameter 'path1')", because it
 * builds its config and package paths from APPDATA / LOCALAPPDATA / USERPROFILE (HOME on
 * Unix). Fill in whatever is missing from the user's home folder.
 */
export function withUserFolders(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out = { ...env }
  const fill = (name: string, value: string | undefined) => {
    if (value && !getEnv(out, name)) out[name] = value
  }
  const home = getEnv(out, isWindows ? 'USERPROFILE' : 'HOME') || getEnv(out, 'HOME') || homedir()
  if (isWindows) {
    fill('USERPROFILE', home)
    fill('APPDATA', `${home}\\AppData\\Roaming`)
    fill('LOCALAPPDATA', `${home}\\AppData\\Local`)
    const local = getEnv(out, 'LOCALAPPDATA')
    fill('TEMP', `${local}\\Temp`)
    fill('TMP', getEnv(out, 'TEMP'))
    const drive = /^[A-Za-z]:/.exec(home)?.[0]
    fill('HOMEDRIVE', drive)
    fill('HOMEPATH', drive ? home.slice(drive.length) : undefined)
    fill('ProgramData', 'C:\\ProgramData')
    fill('SystemRoot', 'C:\\WINDOWS')
    fill('ProgramFiles', 'C:\\Program Files')
    fill('ProgramFiles(x86)', 'C:\\Program Files (x86)')
  } else {
    fill('HOME', home)
  }
  fill('DOTNET_CLI_HOME', home)
  return out
}

/** Environment for every dotnet the plugin starts: English, parseable, never prompting. */
export function dotnetEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
  return {
    ...withUserFolders(process.env),
    DOTNET_CLI_UI_LANGUAGE: 'en',
    DOTNET_NOLOGO: '1',
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    // dotnet watch: restart on rude edits instead of asking on stdin, and plain text output.
    DOTNET_WATCH_RESTART_ON_RUDE_EDIT: '1',
    DOTNET_WATCH_SUPPRESS_EMOJIS: '1',
    // Without a TTY the terminal logger is off anyway; this keeps old SDKs in line.
    MSBUILDTERMINALLOGGER: 'off',
    ...extra
  }
}

export function spawnDotnet(args: string[], cwd: string, env?: Record<string, string>): ChildProcess {
  return spawnTool('dotnet', args, cwd, env)
}

/** Starts dotnet, docker or a dotnet global tool (an absolute path or a name on PATH). */
export function spawnTool(file: string, args: string[], cwd: string, env?: Record<string, string>): ChildProcess {
  const child = spawn(file, args, {
    cwd,
    env: dotnetEnv(env),
    windowsHide: true,
    // A process group on Unix, so stopping it reaches the app dotnet run started.
    detached: !isWindows,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  return child
}

/**
 * Opens an http(s) URL in the machine's default browser (not Orca's), the way the OS shell does.
 * On Windows url.dll takes the URL as one argument, so `&` in a query string needs no quoting.
 */
export function openInDefaultBrowser(url: string): void {
  if (!/^https?:\/\//i.test(url)) return
  const [file, args] =
    isWindows ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]]
  try {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {
    // No browser opener on this machine: the URL is still a click away in the panel.
  }
}

export function run(
  file: string,
  args: string[],
  timeout = 15000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout, encoding: 'utf8' }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      resolve({ code, stdout: stdout ?? '', stderr: stderr ?? (error?.message ?? '') })
    })
  })
}

/** Stops a process and everything it started (dotnet run starts the app as a child). */
export async function killTree(pid: number, force = true): Promise<boolean> {
  if (isWindows) {
    const result = await run('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])])
    // 128: no such process; it is gone either way.
    return result.code === 0 || result.code === 128
  }
  try {
    process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM')
    return true
  } catch {
    try {
      process.kill(pid, force ? 'SIGKILL' : 'SIGTERM')
      return true
    } catch {
      return false
    }
  }
}

const BUILD_SERVER = /MSBuild\.dll|VBCSCompiler|rzc\.dll|Razor\.Tools|--nodeReuse|\/nodemode:|-nodemode:/i

/** dotnet processes, plus any process whose executable lives under one of `roots`. */
export async function listDotnetProcesses(roots: string[]): Promise<OsProcess[]> {
  if (isWindows) {
    const filters = roots.map((r) => `$_.ExecutablePath -like '${r.replace(/'/g, "''")}*'`).join(' -or ')
    const where = `$_.Name -eq 'dotnet.exe'${filters ? ` -or ${filters}` : ''}`
    const script =
      `Get-CimInstance Win32_Process | Where-Object { ${where} } | ` +
      `Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress`
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 30000)
    if (!result.stdout.trim()) return []
    let rows: unknown
    try {
      rows = JSON.parse(result.stdout)
    } catch {
      return []
    }
    const list = (Array.isArray(rows) ? rows : [rows]) as {
      ProcessId: number
      ParentProcessId: number
      Name: string
      CommandLine: string | null
    }[]
    return list.map((r) => ({
      pid: r.ProcessId,
      ppid: r.ParentProcessId,
      name: r.Name,
      commandLine: r.CommandLine ?? '',
      buildServer: BUILD_SERVER.test(r.CommandLine ?? '')
    }))
  }
  const result = await run('ps', ['-eo', 'pid=,ppid=,comm=,args='])
  const out: OsProcess[] = []
  for (const line of result.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    const [, pid, ppid, comm, args] = m
    const isDotnet = /(^|\/)dotnet$/.test(comm) || /(^|\/)dotnet\s/.test(args)
    const underRoot = roots.some((r) => args.startsWith(r))
    if (!isDotnet && !underRoot) continue
    out.push({
      pid: Number(pid),
      ppid: Number(ppid),
      name: comm.split('/').pop() ?? comm,
      commandLine: args,
      buildServer: BUILD_SERVER.test(args)
    })
  }
  return out
}

/** Pids listening on a TCP port. */
export async function pidsOnPort(port: number): Promise<number[]> {
  const pids = new Set<number>()
  if (isWindows) {
    const result = await run('netstat', ['-ano', '-p', 'tcp'])
    const result6 = await run('netstat', ['-ano', '-p', 'tcpv6'])
    for (const line of (result.stdout + '\n' + result6.stdout).split(/\r?\n/)) {
      const m = /^\s*TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line)
      if (m && m[1].endsWith(`:${port}`) && Number(m[2]) > 0) pids.add(Number(m[2]))
    }
  } else {
    const result = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
    for (const line of result.stdout.split('\n')) if (/^\d+$/.test(line.trim())) pids.add(Number(line.trim()))
  }
  return [...pids]
}

/** Quote an argument for display (and for typing into a terminal). */
export function quoteArg(arg: string): string {
  if (/^[\w@%+=:,./\\-]+$/.test(arg)) return arg
  return isWindows ? `"${arg.replace(/"/g, '\\"')}"` : `'${arg.replace(/'/g, `'\\''`)}'`
}

export const commandLine = (args: string[], file = 'dotnet'): string => [file, ...args].map(quoteArg).join(' ')

/** Every process below `pid`, from a process list (children before grandchildren). */
export function descendants(all: OsProcess[], pid: number): OsProcess[] {
  const out: OsProcess[] = []
  const seen = new Set<number>([pid])
  let frontier = [pid]
  while (frontier.length) {
    const next: number[] = []
    for (const p of all)
      if (frontier.includes(p.ppid) && !seen.has(p.pid)) {
        seen.add(p.pid)
        out.push(p)
        next.push(p.pid)
      }
    frontier = next
  }
  return out
}

const SDK_COMMAND = /\bdotnet(\.exe)?"?\s+(run|watch|build|test|msbuild)\b|MSBuild\.dll|dotnet-watch\.dll/i

/**
 * The app process of a `dotnet run` (or `dotnet watch`) tree: a process below it that is neither
 * an SDK command nor a build server, preferring the one named after the project.
 */
export function appProcess(all: OsProcess[], runPid: number, projectName: string): OsProcess | null {
  const below = descendants(all, runPid).filter((p) => !p.buildServer && !SDK_COMMAND.test(p.commandLine))
  const name = projectName.toLowerCase()
  const named = (p: OsProcess) => p.name.toLowerCase().replace(/\.exe$/, '') === name || p.commandLine.toLowerCase().includes(`${name}.dll`)
  return below.find(named) ?? below[below.length - 1] ?? null
}
