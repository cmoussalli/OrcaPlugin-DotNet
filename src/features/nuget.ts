// 7. NuGet: lists package references with `dotnet list package --format json` (plus
// --outdated and --vulnerable), adds, updates and removes them, and searches nuget.org.
// Under Central Package Management the version is written to Directory.Packages.props.
// Package sources come from the NuGet.Config files that apply to the workspace; search and
// version lists span every enabled source (v3 feeds and local folders).
import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  NUGET_SOURCE,
  type CentralPackages,
  type NugetConfigScope,
  type NugetConfigTarget,
  type NugetSearchResult,
  type NugetSource,
  type NugetSources,
  type NugetState,
  type PackageRef
} from '../protocol.ts'
import {
  compareVersions,
  emptyNugetConfig,
  isCentrallyManaged,
  isPrerelease,
  mergeConfigs,
  mergePackageInfo,
  parseCentralVersions,
  parseNugetConfig,
  parseNupkgName,
  parsePackageList,
  parseSearch,
  canSendCredentials,
  sameOrigin,
  serviceUrl,
  setCentralVersion,
  setSourceCredential,
  setSourceDisabled,
  type ConfigCredential,
  type ParsedConfig
} from '../lib/nuget.ts'
import { fail, isWindows, rootKey, tail, type FeatureHost } from './host.ts'

const PACKAGE_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const VERSION = /^[0-9][0-9A-Za-z.+-]*$/
const CONFIG_NAMES = ['nuget.config', 'NuGet.config', 'NuGet.Config']
const FETCH_TIMEOUT = 20000

const emptyState = (root: string | null): NugetState => ({
  root,
  packages: [],
  listedAt: null,
  outdatedAt: null,
  vulnerableAt: null,
  cpm: null,
  sources: null,
  busy: null,
  error: null
})

async function exists(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** NuGet.Config files in a folder: any casing on Windows, NuGet's three spellings elsewhere; `all` takes every *.config. */
async function configsIn(dir: string, all = false): Promise<string[]> {
  try {
    const names = (await readdir(dir)).sort()
    return names
      .filter((n) => (all ? /\.config$/i.test(n) : isWindows ? n.toLowerCase() === 'nuget.config' : CONFIG_NAMES.includes(n)))
      .map((n) => path.join(dir, n))
  } catch {
    return []
  }
}

const userConfigFile = (): string =>
  isWindows
    ? path.join(process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'NuGet', 'NuGet.Config')
    : path.join(homedir(), '.nuget', 'NuGet', 'NuGet.Config')

const machineConfigDir = (): string =>
  isWindows
    ? path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'NuGet', 'Config')
    : process.platform === 'darwin'
      ? '/Library/Application Support/NuGet/Config'
      : '/etc/opt/NuGet/Config'

const isUrl = (s: string) => /^https?:\/\//i.test(s)

type LoadedConfig = { file: string; scope: NugetConfigScope; parsed: ParsedConfig }
/** A source with what it takes to reach it; the password never leaves the worker. */
type Feed = NugetSource & { credential: ConfigCredential | null }

export class Nuget {
  private readonly states = new Map<string, NugetState>()
  /** Service indexes of v3 feeds, by URL (and whether credentials were sent). */
  private readonly indexes = new Map<string, Promise<unknown>>()
  /** Passwords NuGet encrypted (Windows DPAPI), decrypted once. */
  private readonly secrets = new Map<string, Promise<string>>()

  constructor(private readonly host: FeatureHost) {}

  private current(): NugetState {
    const root = this.host.discovery()?.root ?? null
    if (!root) return emptyState(null)
    let state = this.states.get(rootKey(root))
    if (!state) {
      state = emptyState(root)
      this.states.set(rootKey(root), state)
    }
    return state
  }

  get(): NugetState {
    return this.current()
  }

  private post(state: NugetState): void {
    if (rootKey(state.root ?? '') === rootKey(this.host.discovery()?.root ?? '')) this.host.orca.panels.post('dotnet.nuget', state)
  }

  /** Directory.Packages.props, searched from each project folder up to the workspace root. */
  private async findCentral(root: string): Promise<CentralPackages | null> {
    const projects = this.host.discovery()?.projects ?? []
    const dirs = new Set<string>([root])
    for (const p of projects) {
      for (let dir = path.dirname(p.id); dir.length >= root.length; dir = path.dirname(dir)) {
        dirs.add(dir)
        if (path.dirname(dir) === dir) break
      }
    }
    // The one nearest the root governs the most projects.
    for (const dir of [...dirs].sort((a, b) => a.length - b.length)) {
      const file = path.join(dir, 'Directory.Packages.props')
      if (!(await exists(file))) continue
      const xml = await readFile(file, 'utf8')
      if (!isCentrallyManaged(xml)) continue
      return { file, relPath: path.relative(root, file).split(path.sep).join('/'), versions: parseCentralVersions(xml) }
    }
    return null
  }

  /** Solutions, plus projects no solution lists: what `dotnet list package` is pointed at. */
  private targets(): string[] {
    const d = this.host.discovery()
    if (!d) return []
    return [...d.solutions.map((s) => s.id), ...d.looseProjectIds]
  }

  private async list(root: string, flag: '' | '--outdated' | '--vulnerable'): Promise<{ packages: PackageRef[]; problems: string[] }> {
    const ids = (this.host.discovery()?.projects ?? []).map((p) => p.id)
    const packages: PackageRef[] = []
    const problems: string[] = []
    for (const target of this.targets()) {
      const run = async () => {
        const args = ['list', target, 'package', '--format', 'json', ...(flag ? [flag] : [])]
        const result = await this.host.exec(args, root, { source: NUGET_SOURCE }).done
        return parsePackageList(result.stdout || result.stderr, ids, isWindows)
      }
      let parsed = await run()
      // "No assets file was found": the target was never restored.
      if (parsed.problems.some((p) => /assets file|run.*restore/i.test(p))) {
        await this.host.exec(['restore', target], root, { source: NUGET_SOURCE }).done
        parsed = await run()
      }
      packages.push(...parsed.packages)
      problems.push(...parsed.problems)
    }
    return { packages, problems }
  }

  async refresh(options: { outdated?: boolean; vulnerable?: boolean } = {}): Promise<NugetState> {
    const d = await this.host.ensureDiscovery()
    const state = this.current()
    const release = this.host.acquire('Listing packages')
    state.busy = options.outdated ? 'Checking for updates…' : options.vulnerable ? 'Checking for vulnerabilities…' : 'Listing packages…'
    state.error = null
    this.post(state)
    try {
      state.cpm = await this.findCentral(d.root)
      state.sources = (await this.readSources(d.root)).sources
      const base = await this.list(d.root, '')
      let packages = base.packages
      // Keep what earlier checks found until they run again.
      if (state.outdatedAt) packages = mergePackageInfo(packages, state.packages, 'outdated')
      if (state.vulnerableAt) packages = mergePackageInfo(packages, state.packages, 'vulnerable')
      const problems = [...base.problems]
      if (options.outdated) {
        const outdated = await this.list(d.root, '--outdated')
        packages = mergePackageInfo(packages, outdated.packages, 'outdated')
        problems.push(...outdated.problems)
        state.outdatedAt = Date.now()
      }
      if (options.vulnerable) {
        const vulnerable = await this.list(d.root, '--vulnerable')
        packages = mergePackageInfo(packages, vulnerable.packages, 'vulnerable')
        problems.push(...vulnerable.problems)
        state.vulnerableAt = Date.now()
      }
      const central = state.cpm?.versions ?? {}
      const centralIds = new Set(Object.keys(central).map((k) => k.toLowerCase()))
      state.packages = packages
        .map((p) => ({
          ...p,
          central: centralIds.has(p.id.toLowerCase()),
          // An update can leave `latest` behind what is now resolved.
          latest: p.latest && p.resolved && compareVersions(p.latest, p.resolved) <= 0 ? null : p.latest
        }))
        .sort((a, b) => a.id.localeCompare(b.id))
      state.listedAt = Date.now()
      state.error = problems.length ? [...new Set(problems)].slice(0, 3).join('\n') : null
    } catch (error) {
      state.error = (error as Error).message
    } finally {
      state.busy = null
      release()
      this.post(state)
    }
    return state
  }

  private checkIds(projectIds: string[], id: string): void {
    if (!PACKAGE_ID.test(id)) fail('invalid_params', `"${id}" is not a package id.`)
    if (!projectIds.length) fail('invalid_params', 'Pick at least one project.')
    for (const p of projectIds) this.host.project(p)
  }

  async install(projectIds: string[], id: string, version: string): Promise<NugetState> {
    const d = await this.host.ensureDiscovery()
    this.checkIds(projectIds, id)
    if (!VERSION.test(version)) fail('invalid_params', `"${version}" is not a version.`)
    const state = this.current()
    const release = this.host.acquire(`Installing ${id} ${version}`)
    state.busy = `Installing ${id} ${version}…`
    this.post(state)
    let failure: string | null = null
    try {
      const cpm = await this.findCentral(d.root)
      if (cpm) {
        const xml = await readFile(cpm.file, 'utf8')
        await writeFile(cpm.file, setCentralVersion(xml, id, version), 'utf8')
        this.host.log(NUGET_SOURCE, `── ${cpm.relPath}: ${id} → ${version}`)
      }
      for (const projectId of projectIds) {
        const project = this.host.project(projectId)
        const has = state.packages.some((p) => p.projectId === projectId && p.id.toLowerCase() === id.toLowerCase())
        // Under CPM a project that already references the package only needs the new central version.
        if (cpm && has) continue
        const result = await this.host.exec(['add', project.id, 'package', id, '--version', version], d.root, { source: NUGET_SOURCE }).done
        if (result.code !== 0) failure = `${project.name}: ${tail(`${result.stdout}\n${result.stderr}`, 3)}`
      }
      if (cpm) for (const target of this.targets()) await this.host.exec(['restore', target], d.root, { source: NUGET_SOURCE }).done
    } finally {
      state.busy = null
      release()
    }
    await this.host.ensureDiscovery(true)
    const next = await this.refresh()
    if (failure) fail('action_failed', failure)
    return next
  }

  async remove(projectIds: string[], id: string): Promise<NugetState> {
    const d = await this.host.ensureDiscovery()
    this.checkIds(projectIds, id)
    const state = this.current()
    const release = this.host.acquire(`Removing ${id}`)
    state.busy = `Removing ${id}…`
    this.post(state)
    let failure: string | null = null
    try {
      for (const projectId of projectIds) {
        const project = this.host.project(projectId)
        const result = await this.host.exec(['remove', project.id, 'package', id], d.root, { source: NUGET_SOURCE }).done
        if (result.code !== 0) failure = `${project.name}: ${tail(`${result.stdout}\n${result.stderr}`, 3)}`
      }
    } finally {
      state.busy = null
      release()
    }
    await this.host.ensureDiscovery(true)
    const next = await this.refresh()
    if (failure) fail('action_failed', failure)
    return next
  }

  // ---------------------------------------------------------------- package sources

  /** NuGet.Config files that apply to the workspace, closest first: its folder and the ones above, the user's, machine-wide. */
  private async loadConfigs(root: string): Promise<{ configs: LoadedConfig[]; errors: string[] }> {
    const files: { file: string; scope: NugetConfigScope }[] = []
    for (const file of await configsIn(root)) files.push({ file, scope: 'workspace' })
    for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
      for (const file of await configsIn(dir)) files.push({ file, scope: 'parent' })
      if (path.dirname(dir) === dir) break
    }
    const user = userConfigFile()
    if (await exists(user)) files.push({ file: user, scope: 'user' })
    for (const file of await configsIn(path.join(path.dirname(user), 'config'), true)) files.push({ file, scope: 'user' })
    for (const file of await configsIn(machineConfigDir(), true)) files.push({ file, scope: 'machine' })
    const configs: LoadedConfig[] = []
    const errors: string[] = []
    for (const f of files) {
      try {
        configs.push({ ...f, parsed: parseNugetConfig(await readFile(f.file, 'utf8')) })
      } catch (error) {
        errors.push(`${f.file}: ${(error as Error).message}`)
      }
    }
    return { configs, errors }
  }

  private displayPath(file: string, root: string): string {
    const rel = path.relative(root, file)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/')
    const home = path.relative(homedir(), file)
    if (home && !home.startsWith('..') && !path.isAbsolute(home)) return `~/${home.split(path.sep).join('/')}`
    return file
  }

  private async readSources(root: string): Promise<{ sources: NugetSources; feeds: Feed[]; configs: LoadedConfig[] }> {
    const { configs, errors } = await this.loadConfigs(root)
    const scopes = new Map(configs.map((c) => [c.file, c.scope]))
    const feeds: Feed[] = mergeConfigs(configs).map((s) => {
      const local = !isUrl(s.url)
      const url = local && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s.url) ? path.resolve(path.dirname(s.file), s.url) : s.url
      let c = s.credential
      let credentialNote = s.credentialWithheld
      if (c && !local && !canSendCredentials(url)) {
        // Never over plain http: anyone on the way could read the password.
        credentialNote = `The stored credentials are not sent: ${url} is not https://.`
        c = null
      }
      return {
        name: s.name,
        url,
        enabled: s.enabled,
        file: s.file,
        configPath: this.displayPath(s.file, root),
        scope: scopes.get(s.file) ?? 'user',
        protocolVersion: s.protocolVersion,
        credentials: c?.clearText ? 'clear' : c?.encrypted ? 'encrypted' : 'none',
        username: c?.username ?? null,
        credentialNote,
        local,
        credential: c
      }
    })
    const workspaceFile = configs.find((c) => c.scope === 'workspace')?.file
    const userFile = userConfigFile()
    const target = (file: string, existing: boolean): NugetConfigTarget => ({ file, configPath: this.displayPath(file, root), exists: existing })
    const sources: NugetSources = {
      sources: feeds.map(({ credential: _, ...s }) => s),
      workspace: target(workspaceFile ?? path.join(root, 'nuget.config'), !!workspaceFile),
      user: target(userFile, await exists(userFile)),
      clearTextPasswords: !isWindows,
      readAt: Date.now(),
      error: errors.length ? errors.join('\n') : null
    }
    return { sources, feeds, configs }
  }

  private async workspace(): Promise<string> {
    return this.host.discovery()?.root ?? (await this.host.workspaceRoot())
  }

  /** Reads the sources into the state and posts it. */
  private async updateSources(root: string): Promise<NugetState> {
    const state = this.current()
    state.sources = (await this.readSources(root)).sources
    this.post(state)
    return state
  }

  async sources(): Promise<NugetState> {
    return this.updateSources(await this.workspace())
  }

  private async findSource(root: string, name: string) {
    const read = await this.readSources(root)
    const source = read.feeds.find((f) => f.name.toLowerCase() === name.toLowerCase())
    if (!source) fail('invalid_params', `There is no package source named "${name}".`)
    return { ...read, source }
  }

  /**
   * Adds a source to the workspace's or the user's NuGet.Config, or updates the one of that name
   * there. `dotnet nuget` writes the source; Orca Dot Net writes the credentials itself, so the password
   * is never on a command line: on Windows it is encrypted the way NuGet does (DPAPI, current user,
   * with the password passed on standard input), elsewhere NuGet only reads it in clear text, which a
   * workspace config (one that is easily committed) gets only when explicitly allowed.
   */
  async saveSource(input: {
    name: string
    url: string
    target: 'workspace' | 'user'
    username?: string
    password?: string
    allowClearTextInWorkspace?: boolean
  }): Promise<NugetState> {
    const root = await this.workspace()
    const name = input.name.trim()
    const url = input.url.trim()
    const username = input.username?.trim() ?? ''
    const password = input.password ?? ''
    if (!name || name.startsWith('-') || /[\x00-\x1f"<>]/.test(name)) fail('invalid_params', 'Give the source a name (no quotes or angle brackets).')
    if (!isUrl(url) && !path.isAbsolute(url)) fail('invalid_params', 'The source is an https:// feed URL (ending in index.json for v3) or the full path of a folder.')
    if (!username !== !password) fail('invalid_params', 'Enter both a user name and a password (or personal access token), or neither.')
    if (/[\x00-\x1f]/.test(username) || password.includes('\0')) fail('invalid_params', 'The user name and password may not contain control characters.')
    if (username && !canSendCredentials(url)) fail('invalid_params', 'Credentials can only be saved for an https:// feed: over plain http anyone on the way could read them.')
    if (username && !isWindows && input.target === 'workspace' && !input.allowClearTextInWorkspace)
      fail(
        'invalid_params',
        'On this system NuGet stores the password in clear text, and the workspace nuget.config is easily committed. Save the source with its credentials in the User config instead, or explicitly allow clear text in the workspace config.'
      )
    const { sources } = await this.readSources(root)
    const target = input.target === 'user' ? sources.user : sources.workspace
    if (!target) fail('unavailable', 'Open a workspace first.')
    // Encrypt first: a failure leaves the config untouched.
    const secret = username ? (isWindows ? { username, password: await this.encrypt(password) } : { username, clearTextPassword: password }) : null
    let created = false
    if (!(await exists(target.file))) {
      // A missing user config would otherwise come back with nuget.org; keep it there.
      await writeFile(target.file, emptyNugetConfig(input.target === 'user'), 'utf8')
      created = true
    }
    const inFile = parseNugetConfig(await readFile(target.file, 'utf8')).sources.some((s) => s?.name.toLowerCase() === name.toLowerCase())
    const verb = inFile ? 'update' : 'add'
    const args = inFile ? ['nuget', 'update', 'source', name, '--source', url] : ['nuget', 'add', 'source', url, '--name', name]
    args.push('--configfile', target.file)
    const result = await this.host.exec(args, root, { source: NUGET_SOURCE }).done
    if (result.code !== 0) {
      if (created) await unlink(target.file).catch(() => undefined)
      fail('action_failed', tail(`${result.stdout}\n${result.stderr}`, 3) || `dotnet nuget ${verb} source failed.`)
    }
    if (secret) {
      const xml = await readFile(target.file, 'utf8')
      const next = setSourceCredential(xml, name, secret)
      if (next === xml) fail('action_failed', `Could not save the credentials in ${target.configPath}: it has no <configuration> element.`)
      await writeFile(target.file, next, 'utf8')
      this.host.log(NUGET_SOURCE, `── ${target.configPath}: saved the credentials of ${name} (${isWindows ? 'encrypted for your Windows account' : 'in clear text'})`)
    }
    this.host.log(NUGET_SOURCE, `── ${target.configPath}: ${verb === 'add' ? 'added' : 'updated'} source ${name}`)
    for (const key of [...this.indexes.keys()]) if (key.startsWith(`${url}#`)) this.indexes.delete(key)
    return this.updateSources(root)
  }

  /** NuGet's EncryptionUtility on Windows: DPAPI, current user, entropy "NuGet". The password goes in on stdin. */
  private async encrypt(password: string): Promise<string> {
    const script =
      "Add-Type -AssemblyName System.Security; $p = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $b = [Security.Cryptography.ProtectedData]::Protect($p, [Text.Encoding]::UTF8.GetBytes('NuGet'), 'CurrentUser'); [Console]::Out.Write([Convert]::ToBase64String($b))"
    const r = await this.host.exec(['-NoProfile', '-NonInteractive', '-Command', script], homedir(), {
      file: 'powershell.exe',
      input: Buffer.from(password, 'utf8').toString('base64')
    }).done
    const b64 = r.stdout.trim()
    if (r.code !== 0 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) fail('action_failed', `Could not encrypt the password: ${tail(r.stderr, 2) || 'PowerShell failed'}`)
    return b64
  }

  async removeSource(name: string): Promise<NugetState> {
    const root = await this.workspace()
    const { source } = await this.findSource(root, name)
    if (source.scope === 'machine') fail('invalid_params', `"${source.name}" is in a machine-wide config (${source.file}); edit that file as an administrator.`)
    const result = await this.host.exec(['nuget', 'remove', 'source', source.name, '--configfile', source.file], root, { source: NUGET_SOURCE }).done
    if (result.code !== 0) fail('action_failed', tail(`${result.stdout}\n${result.stderr}`, 3) || 'dotnet nuget remove source failed.')
    return this.updateSources(root)
  }

  /**
   * Disabling writes `<disabledPackageSources>` in the config that defines the source (the user's
   * for a machine-wide one); enabling removes the entry from every config that disables it.
   */
  async enableSource(name: string, enabled: boolean): Promise<NugetState> {
    const root = await this.workspace()
    const { source, configs, sources } = await this.findSource(root, name)
    const edit = async (file: string, create: boolean) => {
      if (create && !(await exists(file))) await writeFile(file, emptyNugetConfig(true), 'utf8')
      const xml = await readFile(file, 'utf8')
      const next = setSourceDisabled(xml, source.name, !enabled)
      if (next === xml && !enabled) fail('action_failed', `Could not edit ${file}: it has no <configuration> element.`)
      if (next !== xml) await writeFile(file, next, 'utf8')
      this.host.log(NUGET_SOURCE, `── ${this.displayPath(file, root)}: ${enabled ? 'enabled' : 'disabled'} source ${source.name}`)
    }
    if (!enabled) await edit(source.scope === 'machine' ? sources.user.file : source.file, source.scope === 'machine')
    else {
      for (const c of configs) {
        if (c.scope === 'machine') continue
        if (c.parsed.disabled.some((d) => d?.disabled && d.name.toLowerCase() === source.name.toLowerCase())) await edit(c.file, false)
      }
    }
    const state = await this.updateSources(root)
    const now = state.sources?.sources.find((s) => s.name.toLowerCase() === source.name.toLowerCase())
    if (now && now.enabled !== enabled) fail('action_failed', `"${source.name}" is still ${now.enabled ? 'enabled' : 'disabled'}: a machine-wide config overrides it.`)
    return state
  }

  // ---------------------------------------------------------------- search and versions

  /** Basic credentials for a feed: a clear-text password, or one NuGet encrypted with DPAPI (Windows). */
  private async authHeader(feed: Feed): Promise<string | null> {
    const c = feed.credential
    if (!c || (!c.clearText && !c.encrypted)) return null
    let password = c.clearText
    if (!password) {
      if (!isWindows) throw new Error('its stored password is encrypted and can only be read on Windows')
      password = await this.decrypt(c.encrypted!)
    }
    return `Basic ${Buffer.from(`${c.username ?? ''}:${password}`, 'utf8').toString('base64')}`
  }

  private decrypt(encrypted: string): Promise<string> {
    let pending = this.secrets.get(encrypted)
    if (!pending) {
      // NuGet's EncryptionUtility: DPAPI, current user, entropy "NuGet". Passed by environment, not on the command line.
      const script =
        "Add-Type -AssemblyName System.Security; $b = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:ORCANET_NUGET_SECRET), [Text.Encoding]::UTF8.GetBytes('NuGet'), 'CurrentUser'); [Console]::Out.Write([Convert]::ToBase64String($b))"
      pending = this.host
        .exec(['-NoProfile', '-NonInteractive', '-Command', script], homedir(), { file: 'powershell.exe', env: { ORCANET_NUGET_SECRET: encrypted } })
        .done.then((r) => {
          const b64 = r.stdout.trim()
          if (r.code !== 0 || !b64) throw new Error('its stored password could not be decrypted')
          return decodeBase64Utf8(b64)
        })
      pending.catch(() => this.secrets.delete(encrypted))
      this.secrets.set(encrypted, pending)
    }
    return pending
  }

  /**
   * GETs `url` for a feed. The feed's credentials go only to https:// URLs of the same origin as
   * the feed's own URL: a service index whose `@id` resources (or redirects) point at another host
   * is still read, just without the Authorization header.
   */
  private async fetchFeed(feed: Feed, url: string, redirects = 0): Promise<Response> {
    const send = !!feed.credential && canSendCredentials(url) && sameOrigin(feed.url, url)
    const auth = send ? await this.authHeader(feed) : null
    // With credentials, redirects are followed by hand so the header never follows one to another host.
    const res = await fetch(url, { headers: auth ? { Authorization: auth } : {}, redirect: auth ? 'manual' : 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT) })
    if (auth && res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location || redirects >= 5) throw new Error(`the feed answered ${res.status} without a usable redirect`)
      return this.fetchFeed(feed, new URL(location, url).href, redirects + 1)
    }
    if (res.status === 401 || res.status === 403) {
      if (auth) throw new Error(`the feed refused the stored credentials (${res.status})`)
      if (feed.credential && !sameOrigin(feed.url, url))
        throw new Error(`${new URL(url).host} asks for credentials (${res.status}), but it is not the feed's host (${new URL(feed.url).host}): Orca Dot Net does not send the feed's credentials there`)
      throw new Error(feed.credentialNote ? `the feed needs credentials (${res.status}). ${feed.credentialNote}` : `the feed needs credentials (${res.status}): add a user name and password or token`)
    }
    return res
  }

  private async service(feed: Feed, type: string): Promise<string> {
    const key = `${feed.url}#${feed.credential ? 'auth' : ''}`
    let index = this.indexes.get(key)
    if (!index) {
      index = this.fetchFeed(feed, feed.url).then(async (r) => {
        if (!r.ok) throw new Error(`the service index answered ${r.status}`)
        try {
          return await r.json()
        } catch {
          throw new Error('not a NuGet v3 feed (v2 feeds cannot be searched here; installing still uses them)')
        }
      })
      index.catch(() => this.indexes.delete(key))
      this.indexes.set(key, index)
    }
    const url = serviceUrl(await index, type)
    if (!url) throw new Error(`the feed does not offer ${type}`)
    // Resources are fetched with the feed's credentials only on the feed's own https origin (see fetchFeed).
    if (!/^https?:\/\//i.test(url)) throw new Error(`the feed's ${type} is not an http(s) URL`)
    return url
  }

  /** Packages in a local folder source: flat `id.version.nupkg` files or `id/version/` folders. */
  private async folderPackages(dir: string): Promise<Map<string, { id: string; versions: string[] }>> {
    const out = new Map<string, { id: string; versions: string[] }>()
    const add = (id: string, version: string) => {
      const entry: { id: string; versions: string[] } = out.get(id.toLowerCase()) ?? { id, versions: [] }
      if (!entry.versions.includes(version)) entry.versions.push(version)
      out.set(id.toLowerCase(), entry)
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
      throw new Error(`the folder ${dir} cannot be read`)
    })
    for (const e of entries) {
      if (e.isFile()) {
        const p = parseNupkgName(e.name)
        if (p) add(p.id, p.version)
      } else if (e.isDirectory() && PACKAGE_ID.test(e.name)) {
        const versions = await readdir(path.join(dir, e.name), { withFileTypes: true }).catch(() => [])
        for (const v of versions) if (v.isDirectory() && VERSION.test(v.name)) add(e.name, v.name)
      }
    }
    return out
  }

  private async searchFeed(feed: Feed, q: string, prerelease: boolean): Promise<NugetSearchResult[]> {
    if (feed.local) {
      const needle = q.toLowerCase()
      return [...(await this.folderPackages(feed.url)).values()]
        .filter((p) => p.id.toLowerCase().includes(needle))
        .map((p) => ({ ...p, versions: p.versions.filter((v) => prerelease || !isPrerelease(v)).sort(compareVersions) }))
        .filter((p) => p.versions.length)
        .slice(0, 30)
        .map((p) => ({ id: p.id, version: p.versions[p.versions.length - 1], description: '', authors: '', totalDownloads: 0, verified: false, projectUrl: null, sources: [feed.name] }))
    }
    const base = await this.service(feed, 'SearchQueryService')
    const res = await this.fetchFeed(feed, `${base}?q=${encodeURIComponent(q)}&take=30&prerelease=${prerelease}&semVerLevel=2.0.0`)
    if (!res.ok) throw new Error(`search answered ${res.status}`)
    return parseSearch(await res.json(), feed.name)
  }

  private async pick(source?: string): Promise<Feed[]> {
    const { feeds } = await this.readSources(await this.workspace())
    if (source) {
      const chosen = feeds.filter((f) => f.name.toLowerCase() === source.toLowerCase())
      if (!chosen.length) fail('invalid_params', `There is no package source named "${source}".`)
      return chosen
    }
    const enabled = feeds.filter((f) => f.enabled)
    if (!enabled.length) fail('unavailable', 'No package source is enabled. Add or enable one under Sources.')
    return enabled
  }

  /** Searches one source, or every enabled one; a package found in several is listed once. */
  async search(query: string, prerelease = false, source?: string): Promise<{ results: NugetSearchResult[]; errors: string[] }> {
    const q = query.trim()
    if (!q) return { results: [], errors: [] }
    const feeds = await this.pick(source)
    const settled = await Promise.allSettled(feeds.map((f) => this.searchFeed(f, q, prerelease)))
    const merged = new Map<string, NugetSearchResult>()
    const errors: string[] = []
    settled.forEach((s, i) => {
      if (s.status === 'rejected') return void errors.push(`${feeds[i].name}: ${(s.reason as Error).message}`)
      for (const r of s.value) {
        const seen = merged.get(r.id.toLowerCase())
        if (!seen) {
          merged.set(r.id.toLowerCase(), { ...r })
          continue
        }
        seen.sources.push(...r.sources.filter((n) => !seen.sources.includes(n)))
        if (compareVersions(r.version, seen.version) > 0) seen.version = r.version
        seen.description ||= r.description
        seen.authors ||= r.authors
        seen.projectUrl ??= r.projectUrl
        seen.totalDownloads = Math.max(seen.totalDownloads, r.totalDownloads)
        seen.verified ||= r.verified
      }
    })
    return { results: [...merged.values()], errors }
  }

  private async feedVersions(feed: Feed, id: string): Promise<string[]> {
    if (feed.local) return (await this.folderPackages(feed.url)).get(id.toLowerCase())?.versions ?? []
    let base = await this.service(feed, 'PackageBaseAddress/3.0.0')
    if (!base.endsWith('/')) base += '/'
    const res = await this.fetchFeed(feed, `${base}${id.toLowerCase()}/index.json`)
    if (res.status === 404) return []
    if (!res.ok) throw new Error(`versions answered ${res.status}`)
    return ((await res.json()) as { versions?: string[] }).versions ?? []
  }

  /** Versions of a package across the enabled sources, newest first. */
  async versions(id: string, prerelease = false): Promise<{ versions: string[]; errors: string[] }> {
    if (!PACKAGE_ID.test(id)) fail('invalid_params', `"${id}" is not a package id.`)
    const feeds = await this.pick()
    const settled = await Promise.allSettled(feeds.map((f) => this.feedVersions(f, id)))
    const all = new Map<string, string>()
    const errors: string[] = []
    settled.forEach((s, i) => {
      if (s.status === 'rejected') errors.push(`${feeds[i].name}: ${(s.reason as Error).message}`)
      else for (const v of s.value) if (!all.has(v.toLowerCase())) all.set(v.toLowerCase(), v)
    })
    const versions = [...all.values()].filter((v) => prerelease || !isPrerelease(v)).sort(compareVersions).reverse()
    return { versions, errors }
  }
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64)
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
}
