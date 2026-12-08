import type { BuildRecord, LogLevel, ProjectKind, RunStatus } from '../protocol'

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export const KIND_LABEL: Record<ProjectKind, string> = {
  web: 'Web API',
  blazor: 'Blazor',
  maui: 'MAUI',
  desktop: 'Desktop',
  console: 'Console',
  worker: 'Worker',
  aspire: 'Aspire',
  test: 'Test',
  library: 'Library',
  unknown: 'Project'
}

export const STATUS_LABEL: Record<RunStatus, string> = {
  building: 'Building',
  running: 'Running',
  waiting: 'Waiting for changes',
  stopping: 'Stopping',
  stopped: 'Stopped',
  exited: 'Exited',
  crashed: 'Crashed'
}

export const RUN_TONE: Record<RunStatus, Tone> = {
  building: 'accent',
  running: 'success',
  waiting: 'warning',
  stopping: 'warning',
  stopped: 'neutral',
  exited: 'neutral',
  crashed: 'danger'
}

export const BUILD_TONE: Record<BuildRecord['status'], Tone> = {
  running: 'accent',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral'
}

export const ACTION_LABEL: Record<BuildRecord['action'], string> = {
  build: 'Build',
  rebuild: 'Rebuild',
  clean: 'Clean',
  restore: 'Restore',
  'format-check': 'Format check',
  'format-fix': 'Format fix'
}

export function levelTone(level: LogLevel): { tone?: Tone; muted?: boolean } {
  switch (level) {
    case 'critical':
    case 'error':
      return { tone: 'danger' }
    case 'warn':
      return { tone: 'warning' }
    case 'info':
      return { tone: 'accent' }
    case 'debug':
    case 'trace':
      return { muted: true }
    default:
      return {}
  }
}

export const LEVEL_TAG: Record<LogLevel, string> = {
  trace: 'TRC',
  debug: 'DBG',
  info: 'INF',
  warn: 'WRN',
  error: 'ERR',
  critical: 'CRT',
  none: '   '
}

const LEVEL_RANK: Record<LogLevel, number> = { trace: 0, debug: 1, none: 2, info: 2, warn: 3, error: 4, critical: 5 }

export function passesLevel(level: LogLevel, filter: 'all' | 'info' | 'warn' | 'error'): boolean {
  if (filter === 'all') return true
  const min = filter === 'info' ? 2 : filter === 'warn' ? 3 : 4
  return LEVEL_RANK[level] >= min
}

export function tfmLabel(tfms: string[]): string {
  return tfms.join(', ')
}

export function duration(ms: number | null): string {
  if (ms === null) return '…'
  if (ms < 1000) return `${ms} ms`
  const s = ms / 1000
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`
}

export function clock(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** The last path segment, for either separator. */
export const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p
