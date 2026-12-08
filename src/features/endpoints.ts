// 5. URLs and endpoints: quick links of a running app (Swagger, Scalar, OpenAPI, health, the
// Aspire dashboard), probed so the panel shows only what answers, and .http files sent from the panel.
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { HttpFile, HttpResponse, ProbeLink } from '../protocol.ts'
import { sendHttp } from '../lib/httpclient.ts'
import { answered, candidates, reachable } from '../lib/links.ts'
import { parseHttpEnv, parseHttpFile, resolve, type NamedResponse } from '../lib/httpfile.ts'
import { fail, isWindows, rootKey, type FeatureHost } from './host.ts'

const SKIP_DIRS = new Set(['bin', 'obj', 'node_modules', 'packages', 'testresults', 'artifacts', 'dist', 'wwwroot'])
const MAX_FILES = 200

export class Endpoints {
  /** Responses of named requests (`# @name x`), by file, so later requests can use them. */
  private readonly named = new Map<string, Record<string, NamedResponse>>()

  constructor(private readonly host: FeatureHost) {}

  async probe(projectId: string): Promise<ProbeLink[]> {
    const project = this.host.project(projectId)
    const run = this.host.runOf(projectId)
    const urls = run?.urls.length ? run.urls : (project.launchProfiles.find((p) => p.runnable)?.applicationUrl?.split(';') ?? [])
    // Prefer http: no certificate questions, and Kestrel serves the same endpoints on both.
    const base = reachable(urls.find((u) => u.startsWith('http:')) ?? urls[0] ?? '').replace(/\/+$/, '')
    const links: ProbeLink[] = []
    if (base) {
      const checked = await Promise.all(
        candidates(project.packages).map(async (c) => {
          const url = c.path === '/' ? base : `${base}${c.path}`
          const r = await sendHttp({ method: 'GET', url, timeoutMs: 2500, maxBytes: 4096 })
          const status = r.error ? null : r.status
          return { kind: c.kind, label: c.label, url, status, ok: answered(c.kind, status) } satisfies ProbeLink
        })
      )
      // One link per group (Scalar's two routes, /health and /healthz): the first that answered,
      // else the first tried, in candidate order.
      const group = (l: ProbeLink) => (l.kind === 'scalar' || l.kind === 'health' ? l.kind : `${l.kind}:${l.label}`)
      for (const link of checked) {
        if (links.some((x) => group(x) === group(link))) continue
        links.push(checked.find((x) => group(x) === group(link) && x.ok) ?? link)
      }
    }
    if (run?.dashboardUrl) links.push({ kind: 'dashboard', label: 'Aspire dashboard', url: run.dashboardUrl, status: null, ok: true })
    return links
  }

  // ---------------------------------------------------------------- .http files

  private async findHttpFiles(root: string): Promise<string[]> {
    const found: string[] = []
    const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
    while (queue.length && found.length < MAX_FILES) {
      const { dir, depth } = queue.shift()!
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) {
          if (depth < 6 && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name.toLowerCase())) queue.push({ dir: full, depth: depth + 1 })
        } else if (e.isFile() && /\.(http|rest)$/i.test(e.name)) found.push(full)
      }
    }
    return found.sort()
  }

  /** http-client.env.json (and .user) from the file's folder up to the root; nearer files win. */
  private async environments(file: string, root: string): Promise<Record<string, Record<string, string>>> {
    const texts: string[] = []
    const dirs: string[] = []
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      dirs.push(dir)
      if (rootKey(dir) === rootKey(root) || path.dirname(dir) === dir) break
    }
    for (const dir of dirs.reverse())
      for (const name of ['http-client.env.json', 'http-client.env.json.user']) {
        try {
          texts.push(await readFile(path.join(dir, name), 'utf8'))
        } catch {
          // Not there.
        }
      }
    return parseHttpEnv(texts)
  }

  async files(): Promise<HttpFile[]> {
    const d = await this.host.ensureDiscovery()
    const out: HttpFile[] = []
    for (const file of await this.findHttpFiles(d.root)) {
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch {
        continue
      }
      const parsed = parseHttpFile(text)
      const envs = await this.environments(file, d.root)
      const owner = d.projects
        .filter((p) => {
          const rel = path.relative(path.dirname(p.id), file)
          return !rel.startsWith('..') && !path.isAbsolute(rel)
        })
        .sort((a, b) => b.id.length - a.id.length)[0]
      out.push({
        file,
        relPath: path.relative(d.root, file).split(path.sep).join('/'),
        projectId: owner?.id ?? null,
        variables: parsed.variables,
        requests: parsed.requests,
        environments: Object.keys(envs).filter((e) => e !== '$shared')
      })
    }
    return out
  }

  async send(file: string, index: number, envName?: string | null): Promise<HttpResponse> {
    const d = await this.host.ensureDiscovery()
    const rel = path.relative(d.root, file)
    if (rel.startsWith('..') || path.isAbsolute(rel) || !/\.(http|rest)$/i.test(file)) fail('invalid_params', 'That is not a .http file of this workspace.')
    const parsed = parseHttpFile(await readFile(file, 'utf8'))
    const req = parsed.requests[index]
    if (!req) fail('invalid_params', 'That request is no longer in the file. Reload the list.')
    const envs = await this.environments(file, d.root)
    const env = envName ?? this.host.prefs().httpEnv
    if ((envName ?? null) !== null && envName !== this.host.prefs().httpEnv) await this.host.setPrefs({ httpEnv: envName ?? '' })
    const fileKey = isWindows ? file.toLowerCase() : file
    const responses = this.named.get(fileKey) ?? {}
    const ctx = {
      fileVariables: parsed.variables,
      env: { ...(envs.$shared ?? {}), ...(env ? envs[env] ?? {} : {}) },
      processEnv: process.env,
      responses
    }
    const url = resolve(req.url, ctx)
    const headers = req.headers.map(([k, v]) => [k, resolve(v, ctx)] as const)
    const body = resolve(req.body, ctx)
    const missing = [...new Set([...url.missing, ...headers.flatMap(([, v]) => v.missing), ...body.missing])]
    const requestHeaders = headers.map(([k, v]) => [k, v.text] as [string, string])
    const base: Omit<HttpResponse, 'status' | 'statusText' | 'headers' | 'body' | 'truncated' | 'size' | 'durationMs' | 'error'> = {
      method: req.method,
      url: url.text,
      requestHeaders,
      requestBody: body.text
    }
    if (missing.length)
      return {
        ...base,
        status: 0,
        statusText: '',
        headers: [],
        body: '',
        truncated: false,
        size: 0,
        durationMs: 0,
        error: `Unresolved variable${missing.length === 1 ? '' : 's'}: ${missing.map((m) => `{{${m}}}`).join(', ')}. Define ${missing.length === 1 ? 'it' : 'them'} with @name = value or in http-client.env.json.`
      }
    const result = await sendHttp({ method: req.method, url: reachable(url.text), headers: requestHeaders, body: body.text })
    if (req.name && !result.error) {
      responses[req.name] = { status: result.status, headers: result.headers, body: result.body }
      this.named.set(fileKey, responses)
    }
    return { ...base, ...result }
  }
}
