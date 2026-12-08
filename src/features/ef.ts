// 8. Entity Framework Core through the dotnet-ef tool: DbContexts, migrations (applied and
// pending), add, update the database, remove the last migration, and SQL scripts.
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EF_SOURCE, type EfState, type ProjectInfo } from '../protocol.ts'
import { efError, parseContexts, parseEfVersion, parseMigrations, validMigrationName } from '../lib/ef.ts'
import { fail, rootKey, type FeatureHost } from './host.ts'

const emptyState = (root: string | null): EfState => ({
  root,
  tool: null,
  contexts: [],
  migrations: [],
  listedAt: null,
  dbError: null,
  error: null,
  busy: null
})

/** Projects that reference an EF Core package (provider or design). */
export const usesEf = (p: ProjectInfo): boolean => p.packages.some((x) => /EntityFrameworkCore/i.test(x))

export class Ef {
  private readonly states = new Map<string, EfState>()

  constructor(private readonly host: FeatureHost) {}

  private current(): EfState {
    const root = this.host.discovery()?.root ?? null
    if (!root) return emptyState(null)
    let state = this.states.get(rootKey(root))
    if (!state) {
      state = emptyState(root)
      this.states.set(rootKey(root), state)
    }
    return state
  }

  get(): EfState {
    return this.current()
  }

  private post(state: EfState): void {
    if (rootKey(state.root ?? '') === rootKey(this.host.discovery()?.root ?? '')) this.host.orca.panels.post('dotnet.ef', state)
  }

  /** The migrations project, the startup project and the context, from prefs or sensible defaults. */
  selection(): { project: ProjectInfo; startup: ProjectInfo; context: string } {
    const projects = this.host.discovery()?.projects ?? []
    const prefs = this.host.prefs()
    const byRel = (rel: string) => projects.find((p) => p.relPath === rel)
    const project = byRel(prefs.efProject) ?? projects.find(usesEf)
    if (!project) fail('invalid_params', 'No project references Entity Framework Core. Pick the project that holds the DbContext.')
    const startup =
      byRel(prefs.efStartup) ??
      (project.runnable ? project : undefined) ??
      projects.find((p) => p.runnable && usesEf(p)) ??
      projects.find((p) => p.runnable && (p.kind === 'web' || p.kind === 'worker')) ??
      project
    return { project, startup, context: prefs.efContext }
  }

  private args(command: string[], extra: { context?: boolean; json?: boolean; noBuild?: boolean } = {}): string[] {
    const { project, startup, context } = this.selection()
    const args = ['ef', ...command, '--project', project.id, '--startup-project', startup.id, '--configuration', this.host.prefs().configuration, '--prefix-output']
    if (extra.json) args.push('--json')
    if (extra.noBuild) args.push('--no-build')
    if (extra.context !== false && context) args.push('--context', context)
    return args
  }

  private async ef(args: string[]): Promise<{ code: number | null; output: string }> {
    const root = (await this.host.ensureDiscovery()).root
    const result = await this.host.exec(args, root, { source: EF_SOURCE }).done
    return { code: result.code, output: `${result.stdout}\n${result.stderr}` }
  }

  /** Runs `body` with the build lock and a busy label, then posts the state. */
  private async job<T>(label: string, body: (state: EfState) => Promise<T>): Promise<T> {
    await this.host.ensureDiscovery()
    const state = this.current()
    const release = this.host.acquire(label)
    state.busy = `${label}…`
    state.error = null
    this.post(state)
    try {
      return await body(state)
    } catch (error) {
      state.error = (error as Error).message
      throw error
    } finally {
      state.busy = null
      release()
      this.post(state)
    }
  }

  // ---------------------------------------------------------------- the tool

  async checkTool(): Promise<EfState> {
    const root = (await this.host.ensureDiscovery()).root
    const state = this.current()
    const result = await this.host.exec(['ef', '--version'], root, { source: EF_SOURCE }).done
    const output = `${result.stdout}\n${result.stderr}`
    const version = result.code === 0 ? parseEfVersion(output) : null
    state.tool = {
      version,
      error: version ? null : 'The dotnet-ef tool is not installed. Install it to manage migrations.',
      checkedAt: Date.now()
    }
    this.post(state)
    return state
  }

  async installTool(update = false): Promise<EfState> {
    const root = (await this.host.ensureDiscovery()).root
    // A local tool manifest (.config/dotnet-tools.json, or dotnet-tools.json at the root as newer
    // SDKs write it) gets a local install; otherwise global.
    let local = false
    for (const file of [path.join(root, '.config', 'dotnet-tools.json'), path.join(root, 'dotnet-tools.json')]) {
      try {
        if ((await stat(file)).isFile()) local = true
      } catch {
        // Not there.
      }
    }
    await this.job(update ? 'Updating dotnet-ef' : 'Installing dotnet-ef', async (state) => {
      const args = ['tool', update ? 'update' : 'install', ...(local ? [] : ['--global']), 'dotnet-ef']
      const result = await this.host.exec(args, root, { source: EF_SOURCE }).done
      if (result.code !== 0 && !/already installed/i.test(result.stdout + result.stderr))
        fail('action_failed', efError(`${result.stdout}\n${result.stderr}`))
      return state
    })
    return this.checkTool()
  }

  // ---------------------------------------------------------------- contexts and migrations

  private async listInto(state: EfState, noBuild: boolean): Promise<void> {
    const contexts = await this.ef(this.args(['dbcontext', 'list'], { json: true, context: false, noBuild }))
    const parsedContexts = parseContexts(contexts.output)
    if (contexts.code !== 0 || !parsedContexts) fail('action_failed', efError(contexts.output))
    state.contexts = parsedContexts
    const prefs = this.host.prefs()
    // A remembered context that no longer exists (or none, with several) needs a pick.
    if (prefs.efContext && !parsedContexts.some((c) => c.name === prefs.efContext || c.fullName === prefs.efContext))
      await this.host.setPrefs({ efContext: '' })
    if (!this.host.prefs().efContext && parsedContexts.length > 1) await this.host.setPrefs({ efContext: parsedContexts[0].name })

    // The first call built the projects; the listing can skip that.
    let list = await this.ef(this.args(['migrations', 'list'], { json: true, noBuild: true }))
    let migrations = parseMigrations(list.output)
    state.dbError = null
    if (list.code !== 0 || !migrations) {
      // Usually the database is unreachable: list without connecting (EF Core 7+).
      const offline = await this.ef(this.args(['migrations', 'list', '--no-connect'], { json: true, noBuild: true }))
      const parsed = parseMigrations(offline.output)
      if (offline.code !== 0 || !parsed) fail('action_failed', efError(list.output))
      state.dbError = efError(list.output)
      list = offline
      migrations = parsed
    }
    state.migrations = migrations
    state.listedAt = Date.now()
  }

  async refresh(): Promise<EfState> {
    if (!this.current().tool?.version) {
      const checked = await this.checkTool()
      if (!checked.tool?.version) return checked
    }
    return this.job('Reading migrations', async (state) => {
      await this.listInto(state, false)
      return state
    })
  }

  async add(name: string, outputDir?: string): Promise<EfState> {
    const trimmed = name.trim()
    if (!validMigrationName(trimmed)) fail('invalid_params', 'A migration name is a C# identifier: letters, digits and _, not starting with a digit.')
    return this.job(`Adding migration ${trimmed}`, async (state) => {
      const args = this.args(['migrations', 'add', trimmed], { json: true })
      if (outputDir?.trim()) args.push('--output-dir', outputDir.trim())
      const result = await this.ef(args)
      if (result.code !== 0) fail('action_failed', efError(result.output))
      await this.listInto(state, false)
      return state
    })
  }

  async update(target?: string): Promise<EfState> {
    const label = target === '0' ? 'Reverting all migrations' : target ? `Updating the database to ${target}` : 'Updating the database'
    return this.job(label, async (state) => {
      const result = await this.ef(this.args(['database', 'update', ...(target ? [target] : [])]))
      if (result.code !== 0) fail('action_failed', efError(result.output))
      await this.listInto(state, true)
      return state
    })
  }

  async remove(force = false): Promise<EfState> {
    return this.job('Removing the last migration', async (state) => {
      const result = await this.ef(this.args(['migrations', 'remove', ...(force ? ['--force'] : [])], { json: true }))
      if (result.code !== 0) fail('action_failed', efError(result.output))
      await this.listInto(state, false)
      return state
    })
  }

  async script(options: { from?: string; to?: string; idempotent?: boolean }): Promise<string> {
    return this.job('Generating a SQL script', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'orcanet-ef-'))
      const file = path.join(dir, 'migration.sql')
      try {
        const positional = options.from || options.to ? [options.from || '0', ...(options.to ? [options.to] : [])] : []
        const args = this.args(['migrations', 'script', ...positional, '--output', file])
        if (options.idempotent) args.push('--idempotent')
        const result = await this.ef(args)
        if (result.code !== 0) fail('action_failed', efError(result.output))
        return await readFile(file, 'utf8')
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
    })
  }
}
