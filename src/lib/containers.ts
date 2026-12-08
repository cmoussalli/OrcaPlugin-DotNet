// 11. Containers and Aspire: `docker ps` JSON lines, compose services, the build context a
// Dockerfile expects, and the resources an Aspire AppHost declares.
import type { AspireResource, AspireResourceKind, ContainerInfo } from '../protocol.ts'

/** `Labels` of `docker ps --format json`: "k=v,k=v". Values with commas stay joined to their key. */
export function parseLabels(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  let last: string | null = null
  for (const part of text.split(',')) {
    const eq = part.indexOf('=')
    if (eq > 0 && /^[\w.\-/]+$/.test(part.slice(0, eq))) {
      last = part.slice(0, eq)
      out[last] = part.slice(eq + 1)
    } else if (last) out[last] += `,${part}`
  }
  return out
}

/** One container per line of `docker ps -a --format "{{json .}}"`. */
export function parseDockerPs(text: string): ContainerInfo[] {
  const out: ContainerInfo[] = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    let row: Record<string, unknown>
    try {
      row = JSON.parse(t) as Record<string, unknown>
    } catch {
      continue
    }
    const labels = parseLabels(String(row.Labels ?? ''))
    out.push({
      id: String(row.ID ?? ''),
      name: String(row.Names ?? '').split(',')[0],
      image: String(row.Image ?? ''),
      state: String(row.State ?? '').toLowerCase(),
      status: String(row.Status ?? ''),
      ports: String(row.Ports ?? ''),
      createdAt: String(row.CreatedAt ?? ''),
      composeProject: labels['com.docker.compose.project'] ?? null,
      composeService: labels['com.docker.compose.service'] ?? null,
      composeFiles: (labels['com.docker.compose.project.config_files'] ?? '').split(',').map((f) => f.trim()).filter(Boolean)
    })
  }
  return out
}

/** Host ports a container publishes ("0.0.0.0:8080->80/tcp, [::]:8080->80/tcp" gives 8080). */
export function publishedPorts(ports: string): number[] {
  const out = new Set<number>()
  for (const m of ports.matchAll(/:(\d+)->/g)) out.add(Number(m[1]))
  return [...out]
}

/** Service names under `services:` in a compose file, and its `name:` when set. */
export function parseCompose(text: string): { name: string | null; services: string[] } {
  const lines = text.split(/\r?\n/)
  const name = /^name:\s*["']?([\w.-]+)["']?\s*$/m.exec(text)?.[1] ?? null
  const services: string[] = []
  const at = lines.findIndex((l) => /^services:\s*(#.*)?$/.test(l))
  if (at < 0) return { name, services }
  let indent: number | null = null
  for (const line of lines.slice(at + 1)) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const lead = line.length - line.trimStart().length
    if (lead === 0) break
    indent ??= lead
    if (lead !== indent) continue
    const m = /^\s*["']?([\w.-]+)["']?:\s*(#.*)?$/.exec(line)
    if (m) services.push(m[1])
  }
  return { name, services }
}

/** Compose's default project name: the folder name, lower-cased, without characters it drops. */
export const composeProjectName = (dir: string): string => dir.toLowerCase().replace(/[^a-z0-9_-]/g, '')

/**
 * Local paths a Dockerfile copies from (COPY/ADD without `--from`), in the JSON or plain form.
 * They are relative to the build context, which is what the caller works out from them.
 */
export function dockerfileSources(text: string): string[] {
  const out: string[] = []
  // Joined continuation lines.
  const joined = text.replace(/\\\r?\n/g, ' ')
  for (const raw of joined.split(/\r?\n/)) {
    const m = /^\s*(COPY|ADD)\s+(.*)$/i.exec(raw)
    if (!m) continue
    let rest = m[2].trim()
    if (/--from=/i.test(rest)) continue
    rest = rest.replace(/--[\w-]+=\S+\s*/g, '')
    let parts: string[]
    if (rest.startsWith('[')) {
      try {
        parts = JSON.parse(rest) as string[]
      } catch {
        continue
      }
    } else parts = rest.split(/\s+/)
    for (const p of parts.slice(0, -1)) if (p && p !== '.' && p !== './' && !/^https?:/.test(p) && !p.includes('*')) out.push(p)
  }
  return out
}

/** The suggested image tag for a project or folder: lower case, as Docker requires. */
export const imageTag = (name: string): string => `${name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+/, '') || 'app'}:dev`

const CONTAINER_TYPES = new Set([
  'container', 'dockerfile', 'redis', 'garnet', 'valkey', 'postgres', 'sqlserver', 'mysql', 'mongodb', 'oracle', 'rabbitmq',
  'kafka', 'nats', 'seq', 'elasticsearch', 'qdrant', 'milvus', 'keycloak', 'azurite', 'cosmosdb', 'mailpit', 'ollama', 'minio'
])
const EXECUTABLE_TYPES = new Set(['executable', 'npmapp', 'nodeapp', 'javascriptapp', 'viteapp', 'pythonapp', 'uvicornapp', 'pythonscript', 'golangapp', 'csharpapp'])

function kindOf(type: string): AspireResourceKind {
  const t = type.toLowerCase()
  if (t === 'project') return 'project'
  if (t === 'database') return 'database'
  if (t === 'parameter') return 'parameter'
  if (t === 'connectionstring') return 'connectionString'
  if (CONTAINER_TYPES.has(t)) return 'container'
  if (EXECUTABLE_TYPES.has(t)) return 'executable'
  return 'other'
}

const NOT_RESOURCES = new Set(['ServiceDefaults', 'Services', 'HealthChecks', 'Environment', 'DataVolume', 'DataBindMount', 'Volume', 'BindMount'])

/**
 * The resources an AppHost declares, from its code: `builder.AddRedis("cache")`,
 * `builder.AddProject<Projects.Demo_Api>("api")`, `postgres.AddDatabase("db")`, and which of them
 * each one references (`.WithReference(cache)`). A static reading: resources built in loops or
 * helper methods are missed.
 */
export function parseAppHost(code: string): AspireResource[] {
  const clean = code.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
  const resources: AspireResource[] = []
  const byVar = new Map<string, string>()
  const lineAt = (index: number) => clean.slice(0, index).split('\n').length
  // Statements end at ';'. Within one, the first Add* names the resource; chained Add* (AddDatabase)
  // name child resources.
  let offset = 0
  for (const stmt of clean.split(';')) {
    const start = offset
    offset += stmt.length + 1
    const assigned = /(?:var|[\w<>.?]+)\s+(\w+)\s*=\s*([\w.]+?)\s*\.\s*Add/.exec(stmt) ?? /^\s*(\w+)\s*=\s*([\w.]+?)\s*\.\s*Add/.exec(stmt)
    const declared: AspireResource[] = []
    for (const m of stmt.matchAll(/\.\s*Add(\w+)\s*(?:<\s*([\w.]+)\s*>)?\s*\(\s*(?:name\s*:\s*)?"([^"]+)"/g)) {
      const type = m[1]
      if (NOT_RESOURCES.has(type)) continue
      // `postgres.AddDatabase("db")`: the receiver is a resource variable; chained calls hang off the first.
      const receiver = /(\w+)\s*$/.exec(stmt.slice(0, m.index))?.[1]
      const parent = declared[0]?.name ?? (receiver ? byVar.get(receiver) ?? null : null)
      const r: AspireResource = {
        name: m[3],
        type,
        kind: kindOf(type),
        projectName: type === 'Project' && m[2] ? m[2].replace(/^Projects\./, '').replace(/_/g, '.') : null,
        parent,
        references: [],
        line: lineAt(start + m.index!)
      }
      declared.push(r)
    }
    if (!declared.length) continue
    if (assigned) byVar.set(assigned[1], declared[declared.length - 1].name)
    for (const m of stmt.matchAll(/\.\s*(?:WithReference|WaitFor|WaitForCompletion)\s*\(\s*(\w+)/g)) {
      const target = byVar.get(m[1])
      if (target && !declared[0].references.includes(target)) declared[0].references.push(target)
    }
    resources.push(...declared)
  }
  return resources
}
