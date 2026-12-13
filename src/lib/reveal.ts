// Shows a file or folder in the system file manager (Explorer, Finder, or the desktop's).
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import path from 'node:path'

export type RevealCommand = { file: string; args: string[]; verbatim: boolean }

/**
 * The command that shows a path: a folder is opened, a file is selected in its folder (never
 * opened or run). Explorer needs its own quoting (`/select,"C:\a b\c.txt"`), so its arguments are
 * passed verbatim; Windows paths cannot hold a double quote.
 */
export function revealCommand(full: string, isDir: boolean, platform: string = process.platform): RevealCommand {
  if (platform === 'win32') return { file: 'explorer.exe', args: [isDir ? `"${full}"` : `/select,"${full}"`], verbatim: true }
  if (platform === 'darwin') return { file: 'open', args: isDir ? [full] : ['-R', full], verbatim: false }
  return { file: 'xdg-open', args: [isDir ? full : path.dirname(full)], verbatim: false }
}

/** Resolves a path and says whether it is a folder; null when it does not exist. */
export async function pathKind(p: string): Promise<{ full: string; isDir: boolean } | null> {
  const full = path.resolve(p)
  try {
    return { full, isDir: (await stat(full)).isDirectory() }
  } catch {
    return null
  }
}

/** Starts the file manager on an existing path; false when it could not be started. */
export function revealPath(full: string, isDir: boolean): boolean {
  if (full.includes('"')) return false
  const c = revealCommand(full, isDir)
  try {
    const child = spawn(c.file, c.args, { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: c.verbatim })
    child.on('error', () => undefined)
    child.unref()
    return true
  } catch {
    return false
  }
}
