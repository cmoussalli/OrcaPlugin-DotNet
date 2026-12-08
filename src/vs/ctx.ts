// What the tool window modules (src/vs/tools/*) use from the panel: app.ts fills this in at mount.
// Each module keeps its own state and renders into the bottom tool window area.
import type { Discovery, Prefs, ProjectInfo, RunInfo, Snapshot } from '../protocol'
import type { Child } from './dom'

export type MenuItem =
  | { label: string; icon?: string | (() => Element); key?: string; disabled?: boolean; checked?: boolean; bold?: boolean; action?: () => unknown }
  | { header: string }
  | 'sep'

export type Ctx = {
  /** A worker request; failures show in the banner and resolve to undefined. */
  call<T>(name: string, input?: unknown, timeoutMs?: number): Promise<T | undefined>
  /** Like call, but failures come back as the error message instead of a banner. */
  tryCall<T>(name: string, input?: unknown, timeoutMs?: number): Promise<{ ok: true; value: T } | { ok: false; error: string }>
  /** Re-renders the tool window (and the status bar). */
  redraw(): void
  flash(text: string, icon?: string, ms?: number): void
  banner(text: string, tone?: 'error' | 'warning'): void
  openMenu(x: number, y: number, items: MenuItem[]): void
  openUrl(url: string): Promise<void>
  openFile(file: string): Promise<void>
  showOutput(source: string): void
  saveAs(data: string | ArrayBuffer, suggestedName: string): Promise<boolean>
  snap(): Snapshot | null
  discovery(): Discovery | null
  projects(): ProjectInfo[]
  projectById(id: string): ProjectInfo | undefined
  runOf(id: string): RunInfo | undefined
  prefs(): Prefs | null
  setPrefs(patch: Partial<Prefs>): Promise<void>
  /** Puts a project the worker re-read (after an edit) into the snapshot. */
  replaceProject(project: ProjectInfo): void
  refresh(force?: boolean): Promise<void>
  startProject(project: ProjectInfo): Promise<void>
}

export const ctx = {} as Ctx

/** A tool window in the bottom tab strip. */
export type ToolModule = {
  id: string
  label: string
  title: string
  icon: string
  /** A badge on the tab, such as failed tests. */
  badge?(): { count: number; tone: 'red' | 'green' | 'blue' | 'yellow' } | null
  render(): Child[]
  /** The tab was opened (or the workspace changed while it is open). */
  onShow?(): void
  /** The workspace root changed: forget per-workspace state. */
  onRoot?(root: string | null): void
}
