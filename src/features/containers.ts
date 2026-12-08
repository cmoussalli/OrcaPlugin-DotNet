// 11. Containers and Aspire: Dockerfiles and compose files in the workspace, the containers Docker
// runs, image builds (Dockerfile or the SDK's PublishContainer), compose up/down, and the
// resources each Aspire AppHost declares.
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  DOCKER_SOURCE,
  containerSource,
  type AspireHost,
  type ComposeAction,
  type ComposeFileInfo,
  type ContainerAction,
  type ContainersState,
  type DockerfileInfo
} from '../protocol.ts'
import { composeProjectName, dockerfileSources, imageTag, parseAppHost, parseCompose, parseDockerPs } from '../lib/containers.ts'
import { fail, rootKey, tail, type ExecResult, type FeatureHost } from './host.ts'

const SKIP = new Set(['bin', 'obj', 'node_modules', 'packages', 'artifacts', 'TestResults'])
const DOCKERFILE = /^(Dockerfile(\.[\w.-]+)?|[\w.-]+\.Dockerfile)$/i
const COMPOSE = /^(docker-)?compose(\.[\w.-]+)?\.ya?ml$/i
const TAG = /^[a-z0-9][a-z0-9._/:-]{0,200}$/
const CONTAINER_ID = /^[\w.-]{1,128}$/
const DOCKER_TIMEOUT_MS = 20_000

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function findFiles(root: string): Promise<{ dockerfiles: string[]; compose: string[] }> {
  const dockerfiles: string[] = []
  const compose: string[] = []
  let dirs = 0
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || ++dirs > 4000) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.')) await visit(path.join(dir, e.name), depth + 1)
      } else if (DOCKERFILE.test(e.name)) dockerfiles.push(path.join(dir, e.name))
      else if (COMPOSE.test(e.name)) compose.push(path.join(dir, e.name))
    }
  }
  await visit(root, 0)
  return { dockerfiles: dockerfiles.sort(), compose: compose.sort() }
}

const toPosix = (p: string) => p.split(path.sep).join('/')

/**
 * The build context a Dockerfile expects: the folder (its own, one or two up, or the workspace)
 * where most of its COPY sources exist. Visual Studio's Dockerfiles build from the solution folder.
 */
export async function dockerContext(file: string, root: string): Promise<string> {
  const dir = path.dirname(file)
  let context = dir
  try {
    const sources = dockerfileSources(await readFile(file, 'utf8'))
    if (sources.length) {
      const candidates = [...new Set([dir, path.dirname(dir), path.dirname(path.dirname(dir)), root])].filter((c) => !path.relative(root, c).startsWith('..'))
      let best = -1
      for (const c of candidates) {
        let score = 0
        for (const s of sources) if (await exists(path.join(c, s.replace(/^\.?\//, '')))) score++
        if (score > best) {
          best = score
          context = c
        }
      }
    }
  } catch {
    // Unreadable: build from its own folder.
  }
  return context
}

export class Containers {
  private state: ContainersState = {
    root: null,
    docker: null,
    containers: [],
    dockerfiles: [],
    composeFiles: [],
    aspire: [],
    checkedAt: null,
    busy: null,
    error: null
  }

  constructor(private readonly host: FeatureHost) {}

  private post(): ContainersState {
    this.host.orca.panels.post('dotnet.containers', this.state)
    return this.state
  }

  /** docker with a deadline: a stuck daemon must not hang the panel. */
  private async docker(args: string[], cwd: string, source?: string, timeoutMs = DOCKER_TIMEOUT_MS): Promise<ExecResult> {
    const handle = this.host.exec(args, cwd, { file: 'docker', source, echo: !!source })
    if (!timeoutMs) return handle.done
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<ExecResult>((resolve) => {
      timer = setTimeout(() => {
        void handle.cancel()
        resolve({ code: null, stdout: '', stderr: `docker ${args[0]} did not answer within ${timeoutMs / 1000}s.`, cancelled: true })
      }, timeoutMs)
    })
    const result = await Promise.race([handle.done, timeout])
    clearTimeout(timer)
    return result
  }

  private async dockerfileInfo(file: string, root: string): Promise<DockerfileInfo> {
    const dir = path.dirname(file)
    const project = this.host.discovery()?.projects.find((p) => rootKey(path.dirname(p.id)) === rootKey(dir)) ?? null
    const context = await dockerContext(file, root)
    return {
      file,
      relPath: toPosix(path.relative(root, file)),
      projectId: project?.id ?? null,
      context,
      contextRel: toPosix(path.relative(root, context)) || '.',
      tag: imageTag(project?.name ?? path.basename(dir))
    }
  }

  private async aspireHosts(): Promise<AspireHost[]> {
    const hosts: AspireHost[] = []
    for (const p of this.host.discovery()?.projects ?? []) {
      if (p.kind !== 'aspire') continue
      const dir = path.dirname(p.id)
      let file: string | null = null
      let code = ''
      const names = ['AppHost.cs', 'Program.cs']
      try {
        for (const e of await readdir(dir)) if (e.endsWith('.cs') && !names.includes(e)) names.push(e)
      } catch {
        // Leave it to the defaults.
      }
      for (const name of names) {
        try {
          const text = await readFile(path.join(dir, name), 'utf8')
          if (/DistributedApplication\.CreateBuilder/.test(text)) {
            file = path.join(dir, name)
            code = text
            break
          }
        } catch {
          // Not there.
        }
      }
      hosts.push({ projectId: p.id, name: p.name, file, resources: code ? parseAppHost(code) : [] })
    }
    return hosts
  }

  private async containers(cwd: string): Promise<void> {
    const version = await this.docker(['version', '--format', '{{.Server.Version}}'], cwd)
    if (version.code !== 0) {
      const message = `${version.stderr}\n${version.stdout}`
      this.state.docker = {
        version: null,
        error: /ENOENT|not recognized|Could not start/i.test(message)
          ? 'Docker is not installed (no docker command on PATH).'
          : tail(message, 2) || 'Docker is not running.'
      }
      this.state.containers = []
      return
    }
    this.state.docker = { version: version.stdout.trim() || null, error: null }
    const ps = await this.docker(['ps', '-a', '--no-trunc', '--format', '{{json .}}'], cwd)
    this.state.containers = ps.code === 0 ? parseDockerPs(ps.stdout).sort((a, b) => a.name.localeCompare(b.name)) : []
    if (ps.code !== 0) this.state.error = tail(ps.stderr, 2) || 'docker ps failed.'
  }

  async get(force = false): Promise<ContainersState> {
    const root = this.host.discovery()?.root ?? null
    const sameRoot = !!root && !!this.state.root && rootKey(root) === rootKey(this.state.root)
    if (!force && sameRoot && this.state.checkedAt && Date.now() - this.state.checkedAt < 5000) return this.state
    if (!root) return this.state
    if (!sameRoot) this.state = { ...this.state, root, dockerfiles: [], composeFiles: [], aspire: [], containers: [], docker: null, busy: null }
    this.state.error = null
    const files = await findFiles(root)
    const dockerfiles: DockerfileInfo[] = []
    for (const f of files.dockerfiles) dockerfiles.push(await this.dockerfileInfo(f, root))
    const composeFiles: ComposeFileInfo[] = []
    for (const f of files.compose) {
      let parsed = { name: null as string | null, services: [] as string[] }
      try {
        parsed = parseCompose(await readFile(f, 'utf8'))
      } catch {
        // Unreadable: list it without services.
      }
      composeFiles.push({ file: f, relPath: toPosix(path.relative(root, f)), project: parsed.name ?? composeProjectName(path.basename(path.dirname(f))), services: parsed.services })
    }
    this.state.dockerfiles = dockerfiles
    this.state.composeFiles = composeFiles
    this.state.aspire = await this.aspireHosts()
    await this.containers(root)
    this.state.checkedAt = Date.now()
    return this.post()
  }

  /** Runs one Docker job at a time, showing it as busy, then lists the containers again. */
  private async job(label: string, work: () => Promise<ExecResult>, what: string): Promise<ContainersState> {
    if (this.state.busy) fail('conflict', `${this.state.busy} Wait for it to finish.`)
    this.state.busy = label
    this.state.error = null
    this.post()
    try {
      const result = await work()
      if (result.code !== 0 && !result.cancelled)
        this.state.error = `${what} failed: ${tail(`${result.stdout}\n${result.stderr}`, 3) || `exit code ${result.code}`}`
    } finally {
      this.state.busy = null
    }
    const root = this.state.root ?? this.host.discovery()?.root
    if (root) await this.containers(root)
    return this.post()
  }

  async build(dockerfile: string, tag: string, context?: string | null): Promise<ContainersState> {
    const info = this.state.dockerfiles.find((d) => rootKey(d.file) === rootKey(dockerfile))
    if (!info) fail('invalid_params', 'Unknown Dockerfile. Refresh the Containers window.')
    const t = tag.trim()
    if (!TAG.test(t)) fail('invalid_params', `"${t}" is not a valid image tag (lower case, such as demo-api:dev).`)
    const root = this.state.root!
    const ctx = context ? path.resolve(root, context) : info.context
    if (path.relative(root, ctx).startsWith('..')) fail('invalid_params', 'The build context must be inside the workspace.')
    return this.job(`Building image ${t}…`, () => this.docker(['build', '-f', info.file, '-t', t, ctx], root, DOCKER_SOURCE, 0), `docker build ${t}`)
  }

  /** An image from the project with the SDK's container support: no Dockerfile needed. */
  async publish(projectId: string, tag?: string | null): Promise<ContainersState> {
    const project = this.host.project(projectId)
    const [repo, version] = (tag?.trim() || imageTag(project.name)).split(':')
    if (!TAG.test(repo)) fail('invalid_params', `"${repo}" is not a valid image name.`)
    const release = this.host.acquire(`Publishing container ${repo}`)
    try {
      return await this.job(
        `Publishing ${project.name} as ${repo}:${version || 'latest'}…`,
        () =>
          this.host.exec(
            ['publish', project.id, '-c', 'Release', '--os', 'linux', '/t:PublishContainer', `-p:ContainerRepository=${repo}`, ...(version ? [`-p:ContainerImageTag=${version}`] : [])],
            path.dirname(project.id),
            { source: DOCKER_SOURCE }
          ).done,
        `Publishing ${project.name}`
      )
    } finally {
      release()
    }
  }

  async compose(file: string, action: ComposeAction): Promise<ContainersState> {
    const info = this.state.composeFiles.find((c) => rootKey(c.file) === rootKey(file))
    if (!info) fail('invalid_params', 'Unknown compose file. Refresh the Containers window.')
    const args: Record<ComposeAction, string[]> = {
      up: ['up', '-d', '--remove-orphans'],
      down: ['down'],
      restart: ['restart'],
      pull: ['pull'],
      build: ['build']
    }
    if (!args[action]) fail('invalid_params', `Unknown compose action ${action}.`)
    return this.job(
      `docker compose ${action} (${info.relPath})…`,
      () => this.docker(['compose', '-f', info.file, ...args[action]], path.dirname(info.file), DOCKER_SOURCE, 0),
      `docker compose ${action}`
    )
  }

  async container(id: string, action: ContainerAction): Promise<ContainersState> {
    if (!CONTAINER_ID.test(id)) fail('invalid_params', 'Not a container id.')
    const args: Record<ContainerAction, string[]> = { start: ['start'], stop: ['stop'], restart: ['restart'], remove: ['rm', '-f'] }
    if (!args[action]) fail('invalid_params', `Unknown container action ${action}.`)
    const c = this.state.containers.find((x) => x.id === id || x.id.startsWith(id))
    const cwd = this.state.root ?? this.host.discovery()?.root ?? homedir()
    return this.job(`docker ${action} ${c?.name ?? id}…`, () => this.docker([...args[action], id], cwd, DOCKER_SOURCE, 60_000), `docker ${action}`)
  }

  async logs(id: string, name: string, lines = 500): Promise<string> {
    if (!CONTAINER_ID.test(id)) fail('invalid_params', 'Not a container id.')
    const source = containerSource(name)
    this.host.clearLog(source)
    const cwd = this.state.root ?? this.host.discovery()?.root ?? homedir()
    const n = Math.min(Math.max(Math.round(lines), 10), 5000)
    await this.docker(['logs', '--tail', String(n), '--timestamps', id], cwd, source, 30_000)
    return source
  }

  /** Forget the workspace's files when another one is focused. */
  reset(): void {
    this.state = { ...this.state, root: null, checkedAt: null }
  }
}
