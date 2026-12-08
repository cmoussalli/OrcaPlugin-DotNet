// 13. Worktree-aware ports: each worktree of a repository gets a port slot, so the same project
// can run in several worktrees (parallel agent branches) without fighting over its ports.
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { PortInfo, Prefs, WorktreeInfo, WorktreesState } from '../protocol.ts'
import { assignSlots } from '../lib/ports.ts'
import { rootKey } from './host.ts'

type Workspace = { id: string; kind: 'worktree' | 'folder'; name: string; projectId?: string | null; path: string; branch: string | null; hostId: string | null }
type Project = { id: string; name: string; path: string; hostId: string | null }

const LIST_TTL_MS = 10_000
const isLocal = (hostId: string | null) => !hostId || hostId === 'local'

export class Worktrees {
  private cache: { at: number; workspaces: Workspace[]; projects: Project[]; truncated: boolean } | null = null

  constructor(
    private readonly orca: OrcaWorkerApi,
    private readonly prefs: () => Prefs
  ) {}

  private async lists(): Promise<{ workspaces: Workspace[]; projects: Project[]; truncated: boolean }> {
    if (this.cache && Date.now() - this.cache.at < LIST_TTL_MS) return this.cache
    let workspaces: Workspace[] = []
    let projects: Project[] = []
    let truncated = true
    try {
      const list = await this.orca.host.call('workspace.list')
      workspaces = list.workspaces as Workspace[]
      truncated = list.truncated
    } catch {
      // An Orca without workspace.list: every root is its own main checkout.
    }
    try {
      if (this.orca.host.has('project.list')) projects = (await this.orca.host.call('project.list')).projects as Project[]
    } catch {
      // Older Orca: no project paths, so the main checkout is guessed below.
    }
    this.cache = { at: Date.now(), workspaces, projects, truncated }
    return this.cache
  }

  invalidate(): void {
    this.cache = null
  }

  /** The local worktrees of the repository `root` belongs to, with their slots. */
  private async siblings(root: string): Promise<{ repository: string | null; rows: (Workspace & { slot: number; main: boolean })[] }> {
    const { workspaces, projects, truncated } = await this.lists()
    const self = workspaces.find((w) => rootKey(w.path) === rootKey(root))
    if (!self) return { repository: null, rows: [] }
    const project = self.projectId ? projects.find((p) => p.id === self.projectId) : undefined
    const members = self.projectId
      ? workspaces.filter((w) => w.projectId === self.projectId && isLocal(w.hostId))
      : [self]
    // The main checkout is the project's own folder; without project.list, the folder workspace or the first.
    const mainKey = project
      ? rootKey(project.path)
      : rootKey((members.find((w) => w.kind === 'folder') ?? members.find((w) => !w.branch || /^(main|master)$/.test(w.branch)) ?? members[0]).path)
    const stored = ((await this.orca.storage.get('portSlots')) ?? {}) as Record<string, number>
    const slots = assignSlots(members.map((w) => ({ key: rootKey(w.path), main: rootKey(w.path) === mainKey })), stored)
    // Keep other repositories' slots; drop worktrees Orca no longer lists (when the list is complete).
    const known = new Set(workspaces.map((w) => rootKey(w.path)))
    const next: Record<string, number> = {}
    for (const [k, v] of Object.entries(stored)) if (truncated || known.has(k)) next[k] = v
    Object.assign(next, slots)
    if (JSON.stringify(next) !== JSON.stringify(stored)) await this.orca.storage.set('portSlots', next)
    return {
      repository: project?.name ?? self.projectId ?? null,
      rows: members.map((w) => ({ ...w, slot: slots[rootKey(w.path)] ?? 0, main: rootKey(w.path) === mainKey }))
    }
  }

  offsetFor(slot: number): number {
    const p = this.prefs()
    return p.worktreePorts ? slot * Math.max(0, Math.round(p.portStep)) : 0
  }

  async portInfo(root: string, name?: string): Promise<PortInfo> {
    const { rows } = await this.siblings(root)
    const self = rows.find((w) => rootKey(w.path) === rootKey(root))
    const slot = self?.slot ?? 0
    return { slot, offset: this.offsetFor(slot), worktree: self?.name ?? name ?? path.basename(root) }
  }

  async state(root: string | null): Promise<WorktreesState> {
    const p = this.prefs()
    if (!root) return { repository: null, worktrees: [], step: p.portStep, enabled: p.worktreePorts }
    const { repository, rows } = await this.siblings(root)
    const worktrees: WorktreeInfo[] = rows
      .map((w) => ({
        workspaceId: w.id,
        name: w.name,
        branch: w.branch,
        path: w.path,
        slot: w.slot,
        offset: this.offsetFor(w.slot),
        current: rootKey(w.path) === rootKey(root),
        main: w.main
      }))
      .sort((a, b) => a.slot - b.slot || a.name.localeCompare(b.name))
    return { repository, worktrees, step: p.portStep, enabled: p.worktreePorts }
  }

  /** A local workspace by its id, for running a project in a worktree that is not focused. */
  async workspace(id: string): Promise<Workspace | undefined> {
    const { workspaces } = await this.lists()
    return workspaces.find((w) => w.id === id)
  }
}
