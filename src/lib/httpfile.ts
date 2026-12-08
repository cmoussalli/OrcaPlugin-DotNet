// .http files, as Visual Studio and VS Code's REST Client write them:
//
//   @host = http://localhost:5096          file variable
//   ### Get the forecast                   separator; the rest of the line names the request
//   # @name forecast                       a name later requests can read: {{forecast.response.body.$.x}}
//   GET {{host}}/weatherforecast HTTP/1.1  request line (the method defaults to GET)
//   Accept: application/json               headers, up to the first blank line
//
//   { "body": true }                       body, up to the next ###
//
// Pure: parsing and variable resolution; the worker does the I/O.
import type { HttpRequestDef } from '../protocol.ts'

const METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)\s+(\S.*?)(?:\s+HTTP\/[\d.]+)?\s*$/i
const BARE_URL = /^(https?:\/\/|\{\{)\S*/i

export type ParsedHttpFile = { variables: Record<string, string>; requests: HttpRequestDef[] }

export function parseHttpFile(text: string): ParsedHttpFile {
  const variables: Record<string, string> = {}
  const requests: HttpRequestDef[] = []
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  let block: { name: string | null; start: number; lines: string[] } = { name: null, start: 0, lines: [] }

  const flush = () => {
    const req = parseBlock(block.lines, block.start, block.name)
    if (req) requests.push({ ...req, index: requests.length })
  }

  lines.forEach((line, i) => {
    const sep = /^###\s*(.*)$/.exec(line)
    if (sep) {
      flush()
      block = { name: sep[1].trim() || null, start: i + 1, lines: [] }
      return
    }
    const variable = /^\s*@([\w.$-]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (variable && !block.lines.some((l) => METHODS.test(l.trim()))) {
      variables[variable[1]] = variable[2]
      // A blank in its place keeps the request's line numbers right.
      block.lines.push('')
      return
    }
    block.lines.push(line)
  })
  flush()
  return { variables, requests }
}

function parseBlock(lines: string[], start: number, sepName: string | null): Omit<HttpRequestDef, 'index'> | null {
  let name = sepName
  let i = 0
  // Comments and blank lines before the request line; `# @name x` names it.
  for (; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t) continue
    const comment = /^(#|\/\/)\s*(.*)$/.exec(t)
    if (comment) {
      const named = /^@name\s+(\S+)/.exec(comment[2])
      if (named) name = named[1]
      continue
    }
    break
  }
  if (i >= lines.length) return null
  const first = lines[i].trim()
  let method = 'GET'
  let url: string
  const m = METHODS.exec(first)
  if (m) {
    method = m[1].toUpperCase()
    url = m[2].trim()
  } else if (BARE_URL.test(first)) url = first.replace(/\s+HTTP\/[\d.]+$/i, '')
  else return null
  const line = start + i + 1
  i++
  // Query continuation lines: "    ?a=1" / "    &b=2".
  while (i < lines.length && /^\s+[?&]/.test(lines[i])) url += lines[i++].trim()

  const headers: [string, string][] = []
  for (; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t) {
      i++
      break
    }
    if (/^(#|\/\/)/.test(t)) continue
    const h = /^([^:\s]+)\s*:\s*(.*)$/.exec(t)
    if (h) headers.push([h[1], h[2]])
  }
  const bodyLines = lines.slice(i).filter((l) => !/^\s*(#|\/\/)/.test(l) || /^\s*[{[]/.test(l))
  while (bodyLines.length && !bodyLines[bodyLines.length - 1].trim()) bodyLines.pop()
  return { name, method, url, line, headers, body: bodyLines.join('\n') }
}

/** http-client.env.json: `$shared` values under every environment; `.user` files override. */
export function parseHttpEnv(texts: string[]): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const text of texts) {
    let json: Record<string, Record<string, unknown>>
    try {
      json = JSON.parse(text.replace(/^﻿/, ''))
    } catch {
      continue
    }
    for (const [env, values] of Object.entries(json ?? {})) {
      if (!values || typeof values !== 'object') continue
      const target = (out[env] ??= {})
      for (const [k, v] of Object.entries(values)) if (typeof v !== 'object' || v === null) target[k] = String(v)
    }
  }
  return out
}

export type NamedResponse = { status: number; headers: [string, string][]; body: string }

export type ResolveContext = {
  fileVariables: Record<string, string>
  env: Record<string, string>
  processEnv: Record<string, string | undefined>
  responses: Record<string, NamedResponse>
  now?: Date
}

/** A JSONPath subset: $.a.b[0].c */
export function jsonPath(value: unknown, pathExpr: string): unknown {
  const parts = pathExpr.replace(/^\$\.?/, '').match(/[^.[\]]+|\[\d+\]/g) ?? []
  let cur: unknown = value
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined
    const key = p.startsWith('[') ? Number(p.slice(1, -1)) : p
    cur = (cur as Record<string | number, unknown>)[key]
  }
  return cur
}

function dynamic(expr: string, ctx: ResolveContext): string | undefined {
  const [fn, ...args] = expr.trim().split(/\s+/)
  const now = ctx.now ?? new Date()
  switch (fn) {
    case '$guid':
    case '$uuid':
    case '$random.uuid':
      return crypto.randomUUID()
    case '$timestamp':
      return String(Math.floor(now.getTime() / 1000))
    case '$datetime':
    case '$localDatetime':
      return args[0] === 'rfc1123' ? now.toUTCString() : now.toISOString()
    case '$randomInt': {
      const min = Number(args[0] ?? 0)
      const max = Number(args[1] ?? 1000)
      return String(Math.floor(min + Math.random() * Math.max(0, max - min)))
    }
    case '$processEnv':
      return args[0] ? ctx.processEnv[args[0].replace(/^%/, '')] ?? '' : ''
    default:
      return undefined
  }
}

function lookup(expr: string, ctx: ResolveContext): string | undefined {
  const name = expr.trim()
  if (name.startsWith('$')) return dynamic(name, ctx)
  if (name in ctx.fileVariables) return ctx.fileVariables[name]
  if (name in ctx.env) return ctx.env[name]
  // {{login.response.body.$.token}} / {{login.response.headers.Location}}
  const ref = /^([\w-]+)\.response\.(body|headers)\.?(.*)$/.exec(name)
  if (ref && ctx.responses[ref[1]]) {
    const r = ctx.responses[ref[1]]
    if (ref[2] === 'headers') return r.headers.find(([k]) => k.toLowerCase() === ref[3].toLowerCase())?.[1]
    if (!ref[3] || ref[3] === '*') return r.body
    try {
      const v = jsonPath(JSON.parse(r.body), ref[3])
      return v === undefined ? undefined : typeof v === 'object' ? JSON.stringify(v) : String(v)
    } catch {
      return undefined
    }
  }
  return undefined
}

/** Replaces {{…}}; variables may refer to variables. Returns what stayed unresolved. */
export function resolve(text: string, ctx: ResolveContext): { text: string; missing: string[] } {
  const missing = new Set<string>()
  let out = text
  for (let pass = 0; pass < 8 && /\{\{[^}]+\}\}/.test(out); pass++) {
    let changed = false
    out = out.replace(/\{\{([^}]+)\}\}/g, (m, expr: string) => {
      const value = lookup(expr, ctx)
      if (value === undefined) {
        missing.add(expr.trim())
        return m
      }
      changed = true
      return value
    })
    if (!changed) break
  }
  return { text: out, missing: [...missing] }
}
