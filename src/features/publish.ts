// 14. Publish, as Visual Studio's Publish page: each project's publish profiles (.pubxml in
// Properties/PublishProfiles), created, edited, renamed and deleted here or in Visual Studio,
// and published to a folder, an FTP/FTPS server, a web server (IIS) through Web Deploy, a Web
// Deploy package, a container registry, or Azure (App Service, Functions, Container Apps).
//
// The SDK publishes Web Deploy, packages, containers and zip deploy with credentials itself
// (`dotnet publish -p:PublishProfile`). For a folder, Orca Dot Net sets the destination (and deletes
// what was there when asked); for FTP and Azure through the Azure CLI, it publishes into
// `.orcanet/publish/` and uploads from there. Passwords live in Orca's encrypted secrets.
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import {
  PUBLISH_SOURCE,
  type AzureResource,
  type AzureResourceKind,
  type ProjectInfo,
  type PublishProfile,
  type PublishRecord,
  type PublishState,
  type PublishTools
} from '../protocol.ts'
import { DiagnosticCollector, sortDiagnostics } from '../lib/msbuild.ts'
import { isWindows } from '../lib/proc.ts'
import { pathKind, revealPath } from '../lib/reveal.ts'
import {
  PROFILES_DIR,
  TARGET_LABEL,
  azureTargetOf,
  containerArgs,
  containerOf,
  curlFtpConfig,
  defaultPublishDir,
  ftpTarget,
  githubWorkflow,
  imageName,
  imageRef,
  isTrue,
  joinPath,
  needsPassword,
  parsePubxml,
  parsePublishSettings,
  profilesFromPublishSettings,
  publishArgs,
  publishTarget,
  resolveFolder,
  settingsOf,
  validProfileName,
  validPropertyName,
  writePubxml
} from '../lib/publish.ts'
import { zip, type ZipEntry } from '../lib/zip.ts'
import { dockerContext } from './containers.ts'
import { fail, orcanetDir, rootKey, tail, type ExecHandle, type ExecResult, type FeatureHost } from './host.ts'

const HISTORY_KEY = 'publishHistory'
const MAX_HISTORY = 30
const TOOL_TIMEOUT_MS = 30_000
const AZ_LIST_TIMEOUT_MS = 90_000
/** The user name the Azure CLI's registry tokens go with. */
const ACR_TOKEN_USER = '00000000-0000-0000-0000-000000000000'

const secretKey = (file: string): string => `publish:${rootKey(path.resolve(file))}`
const toPosix = (p: string): string => p.split(path.sep).join('/')
const slug = (s: string): string => s.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'profile'

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

const inside = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child)
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Every file under a folder, as forward-slash paths relative to it. */
async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  const visit = async (sub: string): Promise<void> => {
    for (const e of await readdir(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${e.name}` : e.name
      if (e.isDirectory()) await visit(rel)
      else if (e.isFile()) out.push(rel)
    }
  }
  await visit('')
  return out.sort()
}

/** Thrown when the person cancels; the record ends as cancelled, not failed. */
class Cancelled extends Error {}

type Active = { record: PublishRecord; handle: ExecHandle | null; cancelled: boolean }
type AzCli = { file: string; prefix: string[] }

export const profilesDir = (project: ProjectInfo): string => path.join(path.dirname(project.id), ...PROFILES_DIR)

export class Publish {
  private readonly lists = new Map<string, { list: PublishProfile[]; listedAt: number }>()
  private history: PublishRecord[] = []
  private active: Active | null = null
  private tools: PublishTools | null = null
  private error: string | null = null
  /** undefined until looked for; null when the Azure CLI is not installed. */
  private az: AzCli | null | undefined

  constructor(private readonly host: FeatureHost) {}

  async load(): Promise<void> {
    try {
      const stored = await this.host.orca.storage.get(HISTORY_KEY)
      // A publish still "running" in storage was cut off by a worker restart.
      if (Array.isArray(stored))
        this.history = (stored as PublishRecord[]).map((r) => (r.status === 'running' ? { ...r, status: 'cancelled', step: null } : r))
    } catch {
      // No history yet.
    }
  }

  state(): PublishState {
    const root = this.host.discovery()?.root ?? null
    const entry = root ? this.lists.get(rootKey(root)) : undefined
    return {
      root,
      profiles: entry?.list ?? [],
      listedAt: entry?.listedAt ?? null,
      active: this.active?.record ?? null,
      history: this.history,
      tools: this.tools,
      error: this.error
    }
  }

  private post(): PublishState {
    const state = this.state()
    this.host.orca.panels.post('dotnet.publish', state)
    return state
  }

  /** The profiles of the focused workspace, read again when it was rescanned since (or `force`). */
  async get(force = false): Promise<PublishState> {
    const d = this.host.discovery()
    if (!d) return this.state()
    const entry = this.lists.get(rootKey(d.root))
    if (force || !entry || entry.listedAt < d.scannedAt) await this.scan()
    return this.state()
  }

  private async scan(): Promise<void> {
    const d = this.host.discovery()
    if (!d) return
    const list: PublishProfile[] = []
    for (const project of d.projects) {
      const dir = profilesDir(project)
      let names: string[]
      try {
        names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.pubxml'))
      } catch {
        continue
      }
      for (const name of names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))) {
        try {
          list.push(await this.read(path.join(dir, name), project.id))
        } catch {
          // Unreadable: left out.
        }
      }
    }
    this.lists.set(rootKey(d.root), { list, listedAt: Date.now() })
  }

  private async read(file: string, projectId: string): Promise<PublishProfile> {
    const properties = parsePubxml(await readFile(file, 'utf8'))
    return {
      file,
      name: path.basename(file).replace(/\.pubxml$/i, ''),
      projectId,
      target: publishTarget(properties),
      properties,
      hasPassword: !!(await this.secret(file))
    }
  }

  /** The project a profile file belongs to; only files in a project's PublishProfiles folder. */
  private locate(file: string): { project: ProjectInfo; file: string } {
    const full = path.resolve(file)
    const project = this.host.discovery()?.projects.find((p) => rootKey(profilesDir(p)) === rootKey(path.dirname(full)))
    if (!project || !/\.pubxml$/i.test(full)) fail('invalid_params', 'That is not a publish profile of this workspace. Refresh the Publish window.')
    return { project, file: full }
  }

  // ---------------------------------------------------------------- passwords

  private async secret(file: string): Promise<string | null> {
    try {
      return (await this.host.orca.secrets.get(secretKey(file))) || null
    } catch {
      return null
    }
  }

  private async storeSecret(file: string, password: string | null): Promise<void> {
    try {
      if (password) await this.host.orca.secrets.set(secretKey(file), password)
      else await this.host.orca.secrets.delete(secretKey(file))
    } catch (error) {
      fail('unavailable', `Orca could not ${password ? 'store' : 'remove'} the password (${(error as Error).message}). Enter it when you publish instead.`)
    }
  }

  private async moveSecret(from: string, to: string, copy = false): Promise<void> {
    const value = await this.secret(from)
    if (!value) return
    await this.storeSecret(to, value).catch(() => undefined)
    if (!copy) await this.storeSecret(from, null).catch(() => undefined)
  }

  async setPassword(file: string, password: string | null): Promise<PublishState> {
    await this.host.ensureDiscovery()
    const { file: full } = this.locate(file)
    await this.storeSecret(full, password)
    await this.scan()
    return this.post()
  }

  // ---------------------------------------------------------------- profiles

  async save(input: {
    file?: string
    projectId: string
    name: string
    properties: Record<string, string>
    password?: string
    savePassword?: boolean
  }): Promise<{ profile: PublishProfile; state: PublishState }> {
    await this.host.ensureDiscovery()
    const project = this.host.project(input.projectId)
    const name = input.name.trim()
    if (!validProfileName(name)) fail('invalid_params', 'A profile name becomes a file name: no \\ / : * ? " < > |, and no dot or space at the end.')
    for (const [k, v] of Object.entries(input.properties ?? {}))
      if (!validPropertyName(k) || typeof v !== 'string') fail('invalid_params', `"${k}" is not an MSBuild property.`)
    const dir = profilesDir(project)
    const target = path.join(dir, `${name}.pubxml`)
    let existing: string | null = null
    if (input.file) {
      const { file } = this.locate(input.file)
      existing = await readFile(file, 'utf8')
      if (rootKey(file) !== rootKey(target)) {
        if (await exists(target)) fail('conflict', `${project.name} already has a profile named "${name}".`)
        await this.moveFiles(file, target)
      }
    } else if (await exists(target)) fail('conflict', `${project.name} already has a profile named "${name}".`)
    await mkdir(dir, { recursive: true })
    await writeFile(target, writePubxml(existing, input.properties ?? {}), 'utf8')
    if (input.savePassword === true && input.password) await this.storeSecret(target, input.password)
    else if (input.savePassword === false) await this.storeSecret(target, null).catch(() => undefined)
    await this.scan()
    const profile = this.state().profiles.find((p) => rootKey(p.file) === rootKey(target)) ?? (await this.read(target, project.id))
    return { profile, state: this.post() }
  }

  /** Moves a .pubxml with its .pubxml.user and its password. */
  private async moveFiles(from: string, to: string): Promise<void> {
    await rename(from, to)
    if (await exists(`${from}.user`)) await rename(`${from}.user`, `${to}.user`).catch(() => undefined)
    await this.moveSecret(from, to)
  }

  async rename(file: string, name: string): Promise<{ profile: PublishProfile; state: PublishState }> {
    await this.host.ensureDiscovery()
    const { project, file: full } = this.locate(file)
    const clean = name.trim()
    if (!validProfileName(clean)) fail('invalid_params', 'A profile name becomes a file name: no \\ / : * ? " < > |, and no dot or space at the end.')
    const target = path.join(path.dirname(full), `${clean}.pubxml`)
    if (rootKey(target) !== rootKey(full)) {
      if (await exists(target)) fail('conflict', `${project.name} already has a profile named "${clean}".`)
      await this.moveFiles(full, target)
    } else if (target !== full) await this.moveFiles(full, target) // only the case changed
    await this.scan()
    const profile = this.state().profiles.find((p) => rootKey(p.file) === rootKey(target)) ?? (await this.read(target, project.id))
    return { profile, state: this.post() }
  }

  async duplicate(file: string): Promise<{ profile: PublishProfile; state: PublishState }> {
    await this.host.ensureDiscovery()
    const { project, file: full } = this.locate(file)
    const stem = path.basename(full).replace(/\.pubxml$/i, '')
    let target = path.join(path.dirname(full), `${stem} - Copy.pubxml`)
    for (let i = 2; await exists(target); i++) target = path.join(path.dirname(full), `${stem} - Copy (${i}).pubxml`)
    await writeFile(target, await readFile(full, 'utf8'), 'utf8')
    await this.moveSecret(full, target, true)
    await this.scan()
    const profile = this.state().profiles.find((p) => rootKey(p.file) === rootKey(target)) ?? (await this.read(target, project.id))
    return { profile, state: this.post() }
  }

  async remove(file: string): Promise<PublishState> {
    await this.host.ensureDiscovery()
    const { file: full } = this.locate(file)
    if (this.active && rootKey(this.active.record.file) === rootKey(full)) fail('conflict', 'That profile is publishing. Cancel it first.')
    await unlink(full)
    await unlink(`${full}.user`).catch(() => undefined)
    await this.storeSecret(full, null).catch(() => undefined)
    await this.scan()
    return this.post()
  }

  /** Creates the profiles of an Azure .publishsettings file (Web Deploy, FTP, Zip Deploy). */
  async importSettings(projectId: string, content?: string, file?: string): Promise<{ profiles: PublishProfile[]; state: PublishState }> {
    await this.host.ensureDiscovery()
    const project = this.host.project(projectId)
    let xml = content ?? ''
    if (!xml && file) {
      try {
        xml = await readFile(path.resolve(file.trim().replace(/^"|"$/g, '')), 'utf8')
      } catch (error) {
        fail('invalid_params', `Could not read ${file}: ${(error as Error).message}`)
      }
    }
    const made = profilesFromPublishSettings(parsePublishSettings(xml))
    if (!made.length) fail('invalid_params', 'No Web Deploy, FTP or Zip Deploy profile in that file. Download the publish profile from the Azure portal (Overview → Download publish profile).')
    const dir = profilesDir(project)
    await mkdir(dir, { recursive: true })
    const created: string[] = []
    for (const p of made) {
      let target = path.join(dir, `${p.name}.pubxml`)
      for (let i = 2; await exists(target); i++) target = path.join(dir, `${p.name} (${i}).pubxml`)
      await writeFile(target, writePubxml(null, p.properties), 'utf8')
      if (p.password) await this.storeSecret(target, p.password).catch(() => undefined)
      created.push(target)
    }
    await this.scan()
    const state = this.post()
    return { profiles: state.profiles.filter((p) => created.some((c) => rootKey(c) === rootKey(p.file))), state }
  }

  // ---------------------------------------------------------------- tools

  /** The Azure CLI: on Windows `az` is a .cmd, so its Python is started directly. */
  private async azCli(): Promise<AzCli | null> {
    if (this.az !== undefined) return this.az
    let found: AzCli | null = null
    if (isWindows) {
      const pathVar = Object.entries(process.env).find(([k]) => k.toLowerCase() === 'path')?.[1] ?? ''
      const dirs = [
        ...pathVar.split(';'),
        path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft SDKs', 'Azure', 'CLI2', 'wbin'),
        path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft SDKs', 'Azure', 'CLI2', 'wbin')
      ]
      for (const dir of dirs.map((d) => d.trim().replace(/^"|"$/g, '')).filter(Boolean)) {
        if (!(await exists(path.join(dir, 'az.cmd')))) continue
        const python = path.resolve(dir, '..', 'python.exe')
        if (await exists(python)) {
          found = { file: python, prefix: ['-IBm', 'azure.cli'] }
          break
        }
      }
    } else found = { file: 'az', prefix: [] }
    this.az = found
    return found
  }

  /** A tool run with a deadline, so a hung CLI cannot hold the panel. */
  private async quick(file: string, args: string[], cwd: string, timeoutMs = TOOL_TIMEOUT_MS, env?: Record<string, string>): Promise<ExecResult> {
    const handle = this.host.exec(args, cwd, { file, env })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<ExecResult>((resolve) => {
      timer = setTimeout(() => {
        void handle.cancel()
        resolve({ code: null, stdout: '', stderr: `${path.basename(file)} did not answer within ${timeoutMs / 1000}s.`, cancelled: true })
      }, timeoutMs)
    })
    const result = await Promise.race([handle.done, timeout])
    clearTimeout(timer)
    return result
  }

  private azEnv(): Record<string, string> {
    return { AZURE_CORE_NO_COLOR: 'true', AZURE_CORE_ONLY_SHOW_ERRORS: 'true', AZURE_CORE_COLLECT_TELEMETRY: 'false', PYTHONIOENCODING: 'utf-8' }
  }

  async checkTools(): Promise<PublishState> {
    this.az = undefined
    const cwd = this.host.discovery()?.root ?? homedir()
    const version = async (file: string, args: string[], re: RegExp, env?: Record<string, string>): Promise<string | null> => {
      const r = await this.quick(file, args, cwd, TOOL_TIMEOUT_MS, env)
      if (r.code !== 0) return null
      return re.exec(`${r.stdout}\n${r.stderr}`)?.[1] ?? 'installed'
    }
    const cli = await this.azCli()
    const [docker, curl, az] = await Promise.all([
      version('docker', ['--version'], /version\s+([\w.+-]+)/i),
      version('curl', ['--version'], /^curl\s+(\S+)/m),
      cli ? version(cli.file, [...cli.prefix, 'version', '--output', 'json'], /"azure-cli":\s*"([^"]+)"/, this.azEnv()) : Promise.resolve(null)
    ])
    if (!az) this.az = null
    let msdeploy: string | null = null
    if (isWindows)
      for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((x): x is string => !!x))
        if (await exists(path.join(base, 'IIS', 'Microsoft Web Deploy V3', 'msdeploy.exe'))) msdeploy = 'V3'
    this.tools = { az, docker, curl, msdeploy, checkedAt: Date.now() }
    return this.post()
  }

  /** Apps, function apps, container apps or registries of the signed-in Azure account. */
  async azure(kind: AzureResourceKind): Promise<{ resources: AzureResource[]; error: string | null }> {
    const cli = await this.azCli()
    if (!cli) return { resources: [], error: 'The Azure CLI (az) is not installed. Install it and run az login, or type the names in.' }
    const queries: Record<AzureResourceKind, string[]> = {
      webapp: ['webapp', 'list', '--query', '[].{name:name, resourceGroup:resourceGroup, id:id, host:defaultHostName, kind:kind}'],
      functionapp: ['functionapp', 'list', '--query', '[].{name:name, resourceGroup:resourceGroup, id:id, host:defaultHostName, kind:kind}'],
      containerapp: ['containerapp', 'list', '--query', "[].{name:name, resourceGroup:resourceGroup, id:id, host:properties.configuration.ingress.fqdn, kind:'containerapp'}"],
      acr: ['acr', 'list', '--query', "[].{name:name, resourceGroup:resourceGroup, id:id, host:loginServer, kind:'acr'}"]
    }
    const args = queries[kind]
    if (!args) fail('invalid_params', `Unknown Azure resource kind ${kind}.`)
    const cwd = this.host.discovery()?.root ?? homedir()
    const r = await this.quick(cli.file, [...cli.prefix, ...args, '--output', 'json'], cwd, AZ_LIST_TIMEOUT_MS, this.azEnv())
    const output = `${r.stdout}\n${r.stderr}`
    if (r.code !== 0) {
      if (/az login|not logged in|Please run 'az login'/i.test(output)) return { resources: [], error: 'Sign in to Azure first: run az login in a terminal, then look again.' }
      if (/ENOENT|Could not start/i.test(output)) {
        this.az = null
        return { resources: [], error: 'The Azure CLI (az) is not installed. Install it and run az login, or type the names in.' }
      }
      return { resources: [], error: tail(output, 2) || `az ${args[0]} list failed.` }
    }
    let rows: AzureResource[] = []
    try {
      rows = JSON.parse(r.stdout) as AzureResource[]
    } catch {
      return { resources: [], error: 'The Azure CLI answered with something that is not JSON.' }
    }
    const resources = rows
      .filter((x) => x && typeof x.name === 'string')
      .map((x) => ({ name: x.name, resourceGroup: x.resourceGroup ?? '', id: x.id ?? '', host: x.host ?? null, kind: String(x.kind ?? kind) }))
      .filter((x) => kind !== 'webapp' || !/functionapp/i.test(x.kind))
      .sort((a, b) => a.name.localeCompare(b.name))
    return { resources, error: null }
  }

  // ---------------------------------------------------------------- publishing

  async run(file: string, password?: string): Promise<PublishRecord> {
    if (this.active) fail('conflict', `${this.active.record.profileName} is publishing. Wait for it or cancel it first.`)
    const d = await this.host.ensureDiscovery()
    const { project, file: full } = this.locate(file)
    if (!(await exists(full))) fail('invalid_params', 'That profile no longer exists. Refresh the Publish window.')
    const profile = await this.read(full, project.id)
    const pw = password || (await this.secret(full)) || ''
    if (needsPassword(profile.target, profile.properties) && !pw) fail('invalid_params', `Enter the password for ${profile.properties.UserName} to publish.`)
    const release = this.host.acquire(`Publishing ${project.name}`)
    const props = profile.properties
    const record: PublishRecord = {
      id: `p${Date.now()}`,
      file: full,
      profileName: profile.name,
      projectId: project.id,
      projectName: project.name,
      target: profile.target,
      startedAt: Date.now(),
      durationMs: null,
      status: 'running',
      step: 'Starting…',
      location: null,
      siteUrl: props.SiteUrlToLaunchAfterPublish?.trim() || null,
      error: null,
      errors: 0,
      warnings: 0
    }
    const active: Active = { record, handle: null, cancelled: false }
    this.active = active
    this.error = null
    this.host.clearLog(PUBLISH_SOURCE)
    this.host.log(PUBLISH_SOURCE, `Publishing ${project.name} with ${profile.name} (${TARGET_LABEL[profile.target]})`)
    this.post()
    void this.execute(active, project, profile, pw, d.root).finally(release)
    return record
  }

  async cancel(): Promise<boolean> {
    const active = this.active
    if (!active) return false
    active.cancelled = true
    active.record.step = 'Cancelling…'
    this.post()
    await active.handle?.cancel()
    return true
  }

  /** Resolves with the record once that publish has finished. */
  async wait(id: string, signal?: { aborted: boolean }): Promise<PublishRecord | null> {
    for (;;) {
      const done = this.history.find((r) => r.id === id)
      if (done) return done
      if (signal?.aborted || this.active?.record.id !== id) return this.history.find((r) => r.id === id) ?? null
      await new Promise((r) => setTimeout(r, 300))
    }
  }

  private step(active: Active, text: string): void {
    if (active.cancelled) throw new Cancelled()
    active.record.step = text
    this.post()
  }

  private async execute(active: Active, project: ProjectInfo, profile: PublishProfile, password: string, root: string): Promise<void> {
    const record = active.record
    try {
      await this.deploy(active, project, profile, password, root)
      record.status = 'succeeded'
      this.host.log(PUBLISH_SOURCE, `── Publish succeeded${record.location ? `: ${record.location}` : ''}`)
    } catch (error) {
      if (error instanceof Cancelled || active.cancelled) {
        record.status = 'cancelled'
        this.host.log(PUBLISH_SOURCE, '── Publish cancelled')
      } else {
        record.status = 'failed'
        record.error = (error as Error).message
        this.error = record.error
        this.host.log(PUBLISH_SOURCE, `── Publish failed: ${record.error}`)
      }
    } finally {
      record.durationMs = Date.now() - record.startedAt
      record.step = null
      this.active = null
      this.history = [{ ...record }, ...this.history].slice(0, MAX_HISTORY)
      void this.host.orca.storage.set(HISTORY_KEY, this.history).catch(() => undefined)
      this.post()
    }
  }

  private async deploy(active: Active, project: ProjectInfo, profile: PublishProfile, password: string, root: string): Promise<void> {
    const record = active.record
    const props = profile.properties
    const projectDir = path.dirname(project.id)
    const tfm = project.targetFrameworks[0] ?? ''
    const stageArgs = (dir: string) => publishArgs({ project: project.id, profileFile: profile.file, properties: props, mode: 'stage', publishDir: dir })
    const nativeArgs = (extra: string[] = []) => publishArgs({ project: project.id, profileFile: profile.file, properties: props, mode: 'native', extra })

    switch (profile.target) {
      case 'folder': {
        const dir = path.resolve(resolveFolder(props, projectDir, tfm))
        record.location = dir
        if (isTrue(props.DeleteExistingFiles)) {
          this.step(active, 'Deleting existing files…')
          await this.clearFolder(dir, root, projectDir)
        }
        this.step(active, 'Publishing…')
        await this.dotnet(active, stageArgs(dir), projectDir)
        return
      }
      case 'ftp': {
        const target = ftpTarget(props.PublishUrl ?? '', props.FtpSitePath ?? '')
        if (!target) fail('invalid_params', 'Enter the FTP server (ftp://host or ftps://host) in the profile settings.')
        record.location = target.display
        const stage = await this.stage(root, project, profile)
        this.step(active, 'Publishing…')
        await this.dotnet(active, stageArgs(stage), projectDir)
        await this.ftpUpload(active, stage, target, props.UserName ?? '', password, !/^false$/i.test(props.FtpPassiveMode ?? 'true'))
        return
      }
      case 'webdeploy': {
        if (!isWindows) fail('unavailable', 'Web Deploy publishing needs Windows with Web Deploy installed.')
        record.location = `${props.MSDeployServiceURL || '?'} · ${props.DeployIisAppPath || '?'}`
        this.step(active, 'Publishing with Web Deploy…')
        // MSBuild reads environment variables as properties: the password stays off the command line.
        await this.dotnet(active, nativeArgs(), projectDir, password ? { Password: password } : undefined)
        return
      }
      case 'package': {
        const location = props.PackageLocation?.trim()
        if (location)
          record.location = path.resolve(joinPath(projectDir, location.replace(/\$\(MSBuildProjectName\)/gi, path.basename(project.id).replace(/\.\w+$/, ''))))
        this.step(active, 'Creating the Web Deploy package…')
        await this.dotnet(active, nativeArgs(), projectDir)
        return
      }
      case 'container':
        await this.container(active, project, profile, password, root)
        return
      case 'azure-webapp':
      case 'azure-functions': {
        const method = (props.WebPublishMethod ?? '').toLowerCase()
        if (password && props.UserName?.trim() && (method === 'zipdeploy' || method === 'onedeploy')) {
          // Publish-profile credentials (an imported .publishsettings): the SDK zip-deploys to Kudu.
          record.location = props.PublishUrl || null
          this.step(active, 'Publishing with zip deploy…')
          await this.dotnet(active, nativeArgs(), projectDir, { Password: password })
          return
        }
        await this.azureZip(active, project, profile, root)
        return
      }
      case 'azure-containerapp': {
        const t = azureTargetOf(props)
        if (!t.name || !t.resourceGroup) fail('invalid_params', 'Pick the container app (or enter its resource group and name) in the profile settings.')
        const cli = await this.azCli()
        if (!cli) fail('unavailable', 'Publishing to Azure Container Apps needs the Azure CLI (az). Install it and run az login.')
        const c = containerOf(props, project.name)
        if (!c.registry) fail('invalid_params', 'A container app pulls its image from a registry: pick one in the profile settings.')
        const image = await this.container(active, project, profile, password, root)
        this.step(active, `Updating ${t.name}…`)
        record.location = `${t.name} (${t.resourceGroup}) ← ${image}`
        const args = ['containerapp', 'update', '--name', t.name, '--resource-group', t.resourceGroup, '--image', image, ...(t.subscription ? ['--subscription', t.subscription] : [])]
        await this.azRun(active, cli, args, projectDir)
        return
      }
      default: {
        this.step(active, 'Publishing…')
        await this.dotnet(active, nativeArgs(), projectDir, password ? { Password: password } : undefined)
      }
    }
  }

  /** `<workspace>/.orcanet/publish/<project>-<profile>`, emptied: where FTP and Azure uploads come from. */
  private async stage(root: string, project: ProjectInfo, profile: PublishProfile): Promise<string> {
    const dir = await orcanetDir(root, 'publish', slug(`${project.name}-${profile.name}`))
    for (const e of await readdir(dir)) await rm(path.join(dir, e), { recursive: true, force: true })
    return dir
  }

  /**
   * Empties a destination folder before a publish ("Delete all existing files prior to publish"),
   * never a drive root, the home folder, the workspace, the project, or a folder holding them.
   */
  private async clearFolder(dir: string, root: string, projectDir: string): Promise<void> {
    const full = path.resolve(dir)
    const guarded = [root, projectDir, homedir()]
    if (path.dirname(full) === full || guarded.some((g) => inside(full, g)))
      fail('invalid_params', `Orca Dot Net will not delete the files in ${full}: it holds the workspace, the project or your home folder. Pick a publish folder of its own.`)
    let entries: string[]
    try {
      entries = await readdir(full)
    } catch {
      return // Not there yet.
    }
    for (const e of entries) await rm(path.join(full, e), { recursive: true, force: true })
  }

  private async dotnet(active: Active, args: string[], cwd: string, env?: Record<string, string>): Promise<void> {
    const record = active.record
    if (active.cancelled) throw new Cancelled()
    const collector = new DiagnosticCollector()
    const handle = this.host.exec(args, cwd, {
      source: PUBLISH_SOURCE,
      env,
      onLine: (line) => {
        if (!collector.add(line)) return
        record.errors = collector.errors
        record.warnings = collector.warnings
        this.post()
      }
    })
    active.handle = handle
    const result = await handle.done
    active.handle = null
    if (collector.items.length) this.host.setDiagnostics(sortDiagnostics(collector.items), record.id)
    if (active.cancelled || result.cancelled) throw new Cancelled()
    if (result.code !== 0) {
      const first = collector.items.find((d) => d.severity === 'error')
      fail('action_failed', first ? `${first.code}: ${first.message}` : `dotnet publish failed: ${tail(`${result.stdout}\n${result.stderr}`, 3) || `exit code ${result.code}`}`)
    }
  }

  /** Runs a tool step of the publish (curl, docker, az), streaming into the Publish output. */
  private async tool(active: Active, file: string, args: string[], cwd: string, what: string, options: { env?: Record<string, string>; input?: string; echo?: string; onLine?: (line: string, stream: 'out' | 'err') => void } = {}): Promise<ExecResult> {
    if (active.cancelled) throw new Cancelled()
    if (options.echo) this.host.log(PUBLISH_SOURCE, `── ${new Date().toLocaleTimeString()} ${options.echo}`)
    const handle = this.host.exec(args, cwd, { file, source: PUBLISH_SOURCE, env: options.env, input: options.input, echo: !options.echo, onLine: options.onLine })
    active.handle = handle
    const result = await handle.done
    active.handle = null
    if (active.cancelled || result.cancelled) throw new Cancelled()
    if (result.code !== 0) {
      const output = `${result.stdout}\n${result.stderr}`
      if (/ENOENT|Could not start/i.test(output)) fail('unavailable', `${what} needs ${path.basename(file).replace(/\.exe$/i, '')}, which is not installed (or not on PATH).`)
      fail('action_failed', `${what} failed: ${tail(output, 3) || `exit code ${result.code}`}`)
    }
    return result
  }

  private async azRun(active: Active, cli: AzCli, args: string[], cwd: string): Promise<ExecResult> {
    return this.tool(active, cli.file, [...cli.prefix, ...args, '--only-show-errors'], cwd, `az ${args.slice(0, 2).join(' ')}`, { env: this.azEnv(), echo: `az ${args.join(' ')}` })
  }

  private async ftpUpload(active: Active, stage: string, target: { base: string; tls: boolean; display: string }, user: string, password: string, passive: boolean): Promise<void> {
    const files = await listFiles(stage)
    if (!files.length) fail('action_failed', 'dotnet publish wrote no files to upload.')
    const tmp = await mkdtemp(path.join(tmpdir(), 'orcanet-ftp-'))
    const config = path.join(tmp, 'upload.cfg')
    try {
      await writeFile(config, curlFtpConfig({ base: target.base, files: files.map((rel) => ({ local: path.join(stage, ...rel.split('/')), rel })), user: user || 'anonymous', password, tls: target.tls, passive }), 'utf8')
      this.step(active, `Uploading ${files.length} files to ${target.display}…`)
      let done = 0
      await this.tool(active, 'curl', ['--config', config], stage, 'The FTP upload', {
        echo: `curl (upload ${files.length} files to ${target.display})`,
        onLine: (line, stream) => {
          if (stream !== 'out' || !line.startsWith('uploaded ')) return
          done++
          if (done === files.length || done % 5 === 0) {
            active.record.step = `Uploading files… ${done} of ${files.length}`
            this.post()
          }
        }
      })
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** App Service or Functions through the Azure CLI: publish, zip, `az … deploy`. */
  private async azureZip(active: Active, project: ProjectInfo, profile: PublishProfile, root: string): Promise<void> {
    const record = active.record
    const props = profile.properties
    const t = azureTargetOf(props)
    const functions = profile.target === 'azure-functions'
    if (!t.name || !t.resourceGroup) fail('invalid_params', `Pick the ${functions ? 'function app' : 'app'} (or enter its resource group and name) in the profile settings.`)
    const cli = await this.azCli()
    if (!cli) fail('unavailable', 'Publishing to Azure needs the Azure CLI (az): install it and run az login. Or import the app\'s publish profile (.publishsettings) to deploy with its credentials.')
    record.location = `${t.name}${t.slot ? `/${t.slot}` : ''} (${t.resourceGroup})`
    record.siteUrl ??= `https://${t.name}${t.slot ? `-${t.slot}` : ''}.azurewebsites.net`
    const projectDir = path.dirname(project.id)
    const stage = await this.stage(root, project, profile)
    this.step(active, 'Publishing…')
    await this.dotnet(active, publishArgs({ project: project.id, profileFile: profile.file, properties: props, mode: 'stage', publishDir: stage }), projectDir)

    this.step(active, 'Creating the zip package…')
    const entries: ZipEntry[] = []
    for (const rel of await listFiles(stage)) {
      const full = path.join(stage, ...rel.split('/'))
      const info = await stat(full)
      // Extensionless files of a Linux publish are the app's executables.
      entries.push({ name: rel, data: await readFile(full), mtime: new Date(info.mtimeMs), mode: path.extname(rel) ? 0o644 : 0o755 })
    }
    const archive = `${stage}.zip`
    await writeFile(archive, zip(entries))

    this.step(active, `Deploying to ${t.name}${t.slot ? ` (${t.slot})` : ''}…`)
    const scope = [...(t.slot ? ['--slot', t.slot] : []), ...(t.subscription ? ['--subscription', t.subscription] : [])]
    const args = functions
      ? ['functionapp', 'deployment', 'source', 'config-zip', '--resource-group', t.resourceGroup, '--name', t.name, '--src', archive, ...scope]
      : ['webapp', 'deploy', '--resource-group', t.resourceGroup, '--name', t.name, '--src-path', archive, '--type', 'zip', ...scope]
    try {
      await this.azRun(active, cli, args, projectDir)
    } finally {
      await rm(archive, { force: true }).catch(() => undefined)
    }
  }

  /** Registry credentials for the SDK's container push: the profile's user, or an ACR token from the Azure CLI. */
  private async registryEnv(registry: string, user: string, password: string, cwd: string): Promise<Record<string, string> | undefined> {
    let name = user
    let secret = password
    if ((!name || !secret) && /\.azurecr\.io$/i.test(registry)) {
      const cli = await this.azCli()
      if (cli) {
        const r = await this.quick(cli.file, [...cli.prefix, 'acr', 'login', '--name', registry.replace(/\.azurecr\.io$/i, ''), '--expose-token', '--output', 'json'], cwd, AZ_LIST_TIMEOUT_MS, this.azEnv())
        try {
          const token = (JSON.parse(r.stdout) as { accessToken?: string }).accessToken
          if (r.code === 0 && token) {
            name = ACR_TOKEN_USER
            secret = token
          }
        } catch {
          // No token: the SDK falls back to Docker's stored credentials.
        }
      }
    }
    if (!name || !secret) return undefined
    return { DOTNET_CONTAINER_REGISTRY_UNAME: name, DOTNET_CONTAINER_REGISTRY_PWORD: secret, SDK_CONTAINER_REGISTRY_UNAME: name, SDK_CONTAINER_REGISTRY_PWORD: secret }
  }

  /** Builds and pushes the image (SDK container support, or the project's Dockerfile); answers its first reference. */
  private async container(active: Active, project: ProjectInfo, profile: PublishProfile, password: string, root: string): Promise<string> {
    const record = active.record
    const props = profile.properties
    const c = containerOf(props, project.name)
    if (!/^[a-z0-9][a-z0-9._/-]*$/.test(c.repository)) fail('invalid_params', `"${c.repository}" is not a valid image name (lower case letters, digits, . _ - /).`)
    const image = imageRef(c)
    record.location = c.tags.map((t) => imageRef(c, t)).join(', ')
    const projectDir = path.dirname(project.id)
    const user = props.UserName?.trim() ?? ''

    if (c.method === 'dockerfile') {
      const dockerfile = path.join(projectDir, 'Dockerfile')
      if (!(await exists(dockerfile))) fail('invalid_params', `${project.name} has no Dockerfile. Switch the profile to the .NET SDK container build, or add one.`)
      const context = await dockerContext(dockerfile, root)
      this.step(active, `Building ${image}…`)
      await this.tool(active, 'docker', ['build', '-f', dockerfile, ...c.tags.flatMap((t) => ['-t', imageRef(c, t)]), context], root, 'docker build')
      if (c.registry) {
        if (user && password) {
          this.step(active, `Signing in to ${c.registry}…`)
          await this.tool(active, 'docker', ['login', c.registry, '--username', user, '--password-stdin'], root, 'docker login', { input: `${password}\n` })
        }
        for (const t of c.tags) {
          this.step(active, `Pushing ${imageRef(c, t)}…`)
          await this.tool(active, 'docker', ['push', imageRef(c, t)], root, 'docker push')
        }
      }
      return image
    }

    this.step(active, c.registry ? `Publishing ${image}…` : `Publishing ${image} to the local Docker…`)
    const env = c.registry ? await this.registryEnv(c.registry, user, password, projectDir) : undefined
    // Without a runtime in the profile, a Linux image for this machine's architecture.
    const extra = ['-t:PublishContainer', ...containerArgs(c), ...(props.RuntimeIdentifier?.trim() ? [] : ['--os', 'linux'])]
    await this.dotnet(active, publishArgs({ project: project.id, profileFile: profile.file, properties: props, mode: 'native', extra }), projectDir, env)
    return image
  }

  // ---------------------------------------------------------------- extras

  /** Opens a folder in Explorer, Finder or the desktop's file manager. */
  async openFolder(dir: string): Promise<boolean> {
    const found = await pathKind(dir)
    if (!found) fail('invalid_params', `${path.resolve(dir)} does not exist yet. Publish first.`)
    if (!found.isDir) fail('invalid_params', `${found.full} is not a folder.`)
    return revealPath(found.full, true)
  }

  /**
   * The local folders a profile's files land in, most likely first: the folder itself for a Folder
   * profile, the package's folder, the staging folder FTP and Azure uploads come from, or the
   * SDK's publish folders (obj\…\PubTmp\Out for Web Deploy and zip deploy, bin\…\publish).
   */
  private localFolders(project: ProjectInfo, profile: PublishProfile, root: string): string[] {
    const props = profile.properties
    const projectDir = path.dirname(project.id)
    const s = settingsOf(props)
    const tfm = s.targetFramework || project.targetFrameworks[0] || ''
    const rid = s.runtime ? [s.runtime] : []
    const staged = path.join(root, '.orcanet', 'publish', slug(`${project.name}-${profile.name}`))
    const pubTmp = path.join(projectDir, 'obj', s.configuration, tfm, ...rid, 'PubTmp', 'Out')
    const sdk = path.resolve(joinPath(projectDir, props.PublishDir?.trim() || defaultPublishDir(s.configuration, tfm, s.runtime)))
    switch (profile.target) {
      case 'folder':
        return [path.resolve(resolveFolder(props, projectDir, tfm))]
      case 'package': {
        const location = props.PackageLocation?.trim()
        const pkg = location ? path.dirname(path.resolve(joinPath(projectDir, location.replace(/\$\(MSBuildProjectName\)/gi, path.basename(project.id).replace(/\.\w+$/, ''))))) : null
        return [...(pkg ? [pkg] : []), pubTmp, sdk]
      }
      case 'ftp':
        return [staged]
      case 'azure-webapp':
      case 'azure-functions':
        return [staged, pubTmp, sdk]
      case 'webdeploy':
        return [pubTmp, sdk]
      default:
        return [sdk, pubTmp]
    }
  }

  /** Opens the local folder a profile publishes into (see localFolders); answers which one. */
  async openTarget(file: string): Promise<{ opened: boolean; path: string }> {
    const d = await this.host.ensureDiscovery()
    const { project, file: full } = this.locate(file)
    if (!(await exists(full))) fail('invalid_params', 'That profile no longer exists. Refresh the Publish window.')
    const profile = await this.read(full, project.id)
    const candidates = this.localFolders(project, profile, d.root)
    for (const dir of candidates) {
      const found = await pathKind(dir)
      if (found?.isDir) return { opened: revealPath(found.full, true), path: found.full }
    }
    fail('invalid_params', `${candidates[0]} does not exist yet. Publish ${profile.name} first.`)
  }

  /** Writes `.github/workflows/<project>-<profile>.yml`, publishing like the profile on each push. */
  async workflow(file: string): Promise<string> {
    const d = await this.host.ensureDiscovery()
    const { project, file: full } = this.locate(file)
    const profile = await this.read(full, project.id)
    const yaml = githubWorkflow({
      profileName: profile.name,
      profileRel: toPosix(path.relative(d.root, full)),
      projectName: project.name,
      projectRel: project.relPath,
      target: profile.target,
      properties: profile.properties,
      tfm: project.targetFrameworks[0] ?? 'net8.0'
    })
    const dir = path.join(d.root, '.github', 'workflows')
    await mkdir(dir, { recursive: true })
    const stem = imageName(`${project.name}-${profile.name}`).replace(/\//g, '-')
    let target = path.join(dir, `${stem}.yml`)
    for (let i = 2; await exists(target); i++) target = path.join(dir, `${stem}-${i}.yml`)
    await writeFile(target, yaml, 'utf8')
    await this.host.ensureDiscovery(true).catch(() => undefined)
    return target
  }

  async dispose(): Promise<void> {
    if (this.active) {
      this.active.cancelled = true
      await this.active.handle?.cancel()
    }
  }
}
