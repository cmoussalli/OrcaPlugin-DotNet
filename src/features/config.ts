// 9. Environment and configuration: installed SDKs and runtimes, the global.json pin, the HTTPS
// dev certificate, launch profile environment variables, and user secrets.
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { EnvInfo, GlobalJsonInfo, ProjectInfo, SecretsInfo } from '../protocol.ts'
import {
  devCertState,
  flattenSecrets,
  parseGlobalJson,
  parseListRuntimes,
  parseListSdks,
  parseLooseJson,
  setProfileEnvironment,
  updateGlobalJson
} from '../lib/config.ts'
import { fail, isWindows, rootKey, tail, type FeatureHost } from './host.ts'

const INFO_TTL_MS = 60_000
/** A UserSecretsId; never `.` or `..`, which would make its folder the secrets root or its parent. */
const SECRETS_ID = /^(?!\.{1,2}$)[\w.-]+$/

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** global.json applies from the folder dotnet runs in, upwards. */
async function findGlobalJson(root: string): Promise<string | null> {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'global.json')
    if (await isFile(file)) return file
    if (path.dirname(dir) === dir) return null
  }
}

export function secretsFile(id: string): string {
  if (!SECRETS_ID.test(id)) fail('invalid_params', `UserSecretsId "${id.slice(0, 80)}" has characters Orca Dot Net will not use in a path.`)
  const appData = process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming')
  return isWindows
    ? path.join(appData, 'Microsoft', 'UserSecrets', id, 'secrets.json')
    : path.join(homedir(), '.microsoft', 'usersecrets', id, 'secrets.json')
}

export class Config {
  private readonly cache = new Map<string, EnvInfo>()

  constructor(private readonly host: FeatureHost) {}

  private async text(args: string[], cwd: string): Promise<{ code: number | null; output: string }> {
    const result = await this.host.exec(args, cwd, { echo: false }).done
    return { code: result.code, output: `${result.stdout}\n${result.stderr}` }
  }

  async info(force = false): Promise<EnvInfo> {
    const root = this.host.discovery()?.root ?? null
    const key = rootKey(root ?? '')
    const cached = this.cache.get(key)
    if (!force && cached && Date.now() - cached.checkedAt < INFO_TTL_MS) return cached
    const cwd = root ?? homedir()
    const [sdks, runtimes, version, cert, globalFile] = await Promise.all([
      this.text(['--list-sdks'], cwd),
      this.text(['--list-runtimes'], cwd),
      this.text(['--version'], cwd),
      this.text(['dev-certs', 'https', '--check', '--trust'], cwd),
      findGlobalJson(cwd)
    ])
    let globalJson: GlobalJsonInfo | null = null
    if (globalFile) {
      const parsed = parseGlobalJson(await readFile(globalFile, 'utf8'))
      const rel = root ? path.relative(root, globalFile) : globalFile
      globalJson = { file: globalFile, relPath: rel.split(path.sep).join('/'), ...parsed }
    }
    const active = version.code === 0 ? version.output.trim().split(/\r?\n/)[0].trim() : null
    const info: EnvInfo = {
      root,
      activeSdk: active,
      activeSdkError: active ? null : tail(version.output, 3) || 'dotnet --version failed.',
      sdks: parseListSdks(sdks.output),
      runtimes: parseListRuntimes(runtimes.output),
      globalJson,
      devCert: devCertState(cert.code ?? 1, cert.output),
      checkedAt: Date.now()
    }
    this.cache.set(key, info)
    return info
  }

  /** Writes the sdk section of the global.json that applies (or a new one at the workspace root). */
  async pinSdk(version: string | null, rollForward?: string): Promise<EnvInfo> {
    const d = await this.host.ensureDiscovery()
    if (version !== null && !/^\d+\.\d+\.\d+[\w.-]*$/.test(version)) fail('invalid_params', `"${version}" is not an SDK version.`)
    const ROLL = ['patch', 'feature', 'minor', 'major', 'latestPatch', 'latestFeature', 'latestMinor', 'latestMajor', 'disable']
    if (rollForward && !ROLL.includes(rollForward)) fail('invalid_params', `rollForward must be one of ${ROLL.join(', ')}.`)
    const existing = await findGlobalJson(d.root)
    // A global.json above the workspace belongs to someone else: write one at the root instead.
    const inside = existing && !path.relative(d.root, existing).startsWith('..')
    const file = inside ? existing! : path.join(d.root, 'global.json')
    const current = inside ? await readFile(file, 'utf8') : null
    const next = updateGlobalJson(current, version, rollForward)
    if (next === null) await rm(file, { force: true })
    else await writeFile(file, next, 'utf8')
    return this.info(true)
  }

  async trustCert(): Promise<{ ok: boolean; message: string }> {
    const cwd = this.host.discovery()?.root ?? homedir()
    const result = await this.host.exec(['dev-certs', 'https', '--trust'], cwd, { echo: false }).done
    const output = `${result.stdout}\n${result.stderr}`.trim()
    this.cache.clear()
    const ok = result.code === 0
    return { ok, message: ok ? 'The HTTPS development certificate is trusted.' : tail(output, 3) || `dotnet dev-certs exited with code ${result.code}.` }
  }

  // ---------------------------------------------------------------- launch profiles

  async setLaunchEnv(projectId: string, profile: string, variables: Record<string, string>): Promise<ProjectInfo> {
    const project = this.host.project(projectId)
    const file = path.join(path.dirname(project.id), 'Properties', 'launchSettings.json')
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      fail('invalid_params', `${project.name} has no Properties/launchSettings.json.`)
    }
    let next: string
    try {
      next = setProfileEnvironment(text, profile, variables)
    } catch (error) {
      fail('invalid_params', (error as Error).message)
    }
    await writeFile(file, next, 'utf8')
    const d = await this.host.ensureDiscovery(true)
    return d.projects.find((p) => p.id === projectId) ?? project
  }

  // ---------------------------------------------------------------- user secrets

  private async read(id: string): Promise<SecretsInfo> {
    const file = secretsFile(id)
    let values: Record<string, string> = {}
    try {
      values = flattenSecrets(parseLooseJson(await readFile(file, 'utf8')))
    } catch {
      values = {}
    }
    return { userSecretsId: id, file, values }
  }

  private secretsIdOf(project: ProjectInfo): string | null {
    const id = project.userSecretsId
    if (id && !SECRETS_ID.test(id)) fail('invalid_params', `UserSecretsId "${id}" has characters Orca Dot Net will not use in a path.`)
    return id
  }

  async secrets(projectId: string): Promise<SecretsInfo> {
    const project = this.host.project(projectId)
    const id = this.secretsIdOf(project)
    return id ? this.read(id) : { userSecretsId: null, file: null, values: {} }
  }

  async initSecrets(projectId: string): Promise<SecretsInfo> {
    const project = this.host.project(projectId)
    if (!project.userSecretsId) {
      const result = await this.host.exec(['user-secrets', 'init', '--project', project.id], path.dirname(project.id), { echo: false }).done
      if (result.code !== 0) fail('action_failed', tail(`${result.stdout}\n${result.stderr}`, 3) || 'dotnet user-secrets init failed.')
      await this.host.ensureDiscovery(true)
    }
    return this.secrets(projectId)
  }

  /**
   * Writes secrets.json directly, flattened as `dotnet user-secrets set` writes it. That skips an
   * MSBuild evaluation per change and keeps the value off any command line.
   */
  private async write(projectId: string, change: (values: Record<string, string>) => void): Promise<SecretsInfo> {
    const project = this.host.project(projectId)
    const id = this.secretsIdOf(project)
    if (!id) fail('invalid_params', `${project.name} has no UserSecretsId. Initialize user secrets first.`)
    const current = await this.read(id)
    const values = { ...current.values }
    change(values)
    const file = secretsFile(id)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, `${JSON.stringify(values, null, 2)}\n`, 'utf8')
    return this.read(id)
  }

  setSecret(projectId: string, key: string, value: string): Promise<SecretsInfo> {
    const k = key.trim()
    if (!k) fail('invalid_params', 'A secret needs a key, such as ConnectionStrings:Default.')
    return this.write(projectId, (v) => {
      v[k] = value
    })
  }

  removeSecret(projectId: string, key: string): Promise<SecretsInfo> {
    return this.write(projectId, (v) => {
      delete v[key]
    })
  }
}
