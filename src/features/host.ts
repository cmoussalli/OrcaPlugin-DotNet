// What the feature modules (tests, NuGet, EF Core, environment, endpoints) need from the worker's
// Controller. Keeping it an interface lets each module stay a plain class over it.
import { mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Diagnostic, Discovery, Prefs, ProjectInfo, RunInfo, SendResult } from '../protocol.ts'

export type ExecResult = { code: number | null; stdout: string; stderr: string; cancelled: boolean }

export type ExecHandle = {
  readonly pid: number | null
  readonly done: Promise<ExecResult>
  cancel(): Promise<void>
}

export type ExecOptions = {
  /** Log source the output streams into (shown in the Output window). */
  source?: string
  env?: Record<string, string>
  /** Print the command line into the log first (default true when there is a source). */
  echo?: boolean
  /** The program to start instead of dotnet: docker, or a diagnostics tool. */
  file?: string
  /** Written to the process's standard input, which is then closed (a password for `--password-stdin`). */
  input?: string
  /** Every output line as it arrives (progress, diagnostics). */
  onLine?: (line: string, stream: 'out' | 'err') => void
}

export interface FeatureHost {
  readonly orca: OrcaWorkerApi
  /** The last discovery of the focused workspace. */
  discovery(): Discovery | null
  /** Rescans if needed; fails with `unavailable` when there is no workspace or no project. */
  ensureDiscovery(force?: boolean): Promise<Discovery>
  /** The focused workspace's folder, even when it has no project yet; fails with `unavailable`. */
  workspaceRoot(): Promise<string>
  project(id: string): ProjectInfo
  runOf(projectId: string): RunInfo | undefined
  /** Every run Orca Dot Net started, in any worktree. */
  runs(): RunInfo[]
  prefs(): Prefs
  setPrefs(patch: Partial<Prefs>): Promise<Prefs>
  /** Adds a system line to a log source. */
  log(source: string, text: string): void
  clearLog(source: string): void
  /** The newest lines of a log source, as text. */
  logText(source: string, lines: number): string[]
  /** Starts dotnet (or `options.file`) with these arguments; output streams into `source`. */
  exec(args: string[], cwd: string, options?: ExecOptions): ExecHandle
  /** Takes the build lock (builds, test runs, package and EF commands share it) or fails with `conflict`. */
  acquire(label: string): () => void
  setDiagnostics(items: Diagnostic[], from: string): void
  sendToAgent(body: string): Promise<SendResult>
  setting<T>(key: string, fallback: T): Promise<T>
  notify(title: string, body: string): Promise<void>
}

type HostError = Error & { code: string }

export function fail(code: string, message: string): never {
  const error = new Error(message) as HostError
  error.code = code
  throw error
}

/** The last few meaningful lines of a failed command, for an error message. */
export function tail(output: string, lines = 4): string {
  return output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-lines)
    .join('\n')
}

export const isWindows = process.platform === 'win32'
export const sameRoot = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && (isWindows ? a.toLowerCase() === b.toLowerCase() : a === b)
export const rootKey = (root: string): string => (isWindows ? root.toLowerCase() : root)

/**
 * `<root>/.orcanet`, where Orca Dot Net keeps per-worktree files (agent status, traces and dumps). It
 * holds a `.gitignore` of `*`, so nothing in it is ever committed.
 */
export async function orcanetDir(root: string, ...sub: string[]): Promise<string> {
  const base = path.join(root, '.orcanet')
  await mkdir(path.join(base, ...sub), { recursive: true })
  const ignore = path.join(base, '.gitignore')
  try {
    await stat(ignore)
  } catch {
    await writeFile(ignore, '# Written by Orca Dot Net: keep this folder out of Git.\n*\n', 'utf8')
  }
  return path.join(base, ...sub)
}
