// Endpoint links of a running app: which paths to probe for a project, and what counts as there.
import type { LinkKind } from '../protocol.ts'

/** Wildcard hosts an app binds to are reached through localhost. */
export const reachable = (url: string): string => url.replace(/:\/\/(\+|\*|0\.0\.0\.0|\[::\])(?=[:/]|$)/, '://localhost')

export type Candidate = { kind: LinkKind; label: string; path: string }

/** Links worth probing, from the packages a project references. */
export function candidates(packages: string[]): Candidate[] {
  const has = (re: RegExp) => packages.some((p) => re.test(p))
  const out: Candidate[] = [{ kind: 'app', label: 'App', path: '/' }]
  if (has(/^Swashbuckle\.AspNetCore/i) || has(/^NSwag\.AspNetCore/i)) {
    out.push({ kind: 'swagger', label: 'Swagger UI', path: '/swagger' })
    out.push({ kind: 'openapi', label: 'swagger.json', path: '/swagger/v1/swagger.json' })
  }
  if (has(/^Scalar\.AspNetCore/i)) {
    out.push({ kind: 'scalar', label: 'Scalar', path: '/scalar' })
    out.push({ kind: 'scalar', label: 'Scalar (v1)', path: '/scalar/v1' })
  }
  if (has(/^Microsoft\.AspNetCore\.OpenApi$/i)) out.push({ kind: 'openapi', label: 'OpenAPI', path: '/openapi/v1.json' })
  out.push({ kind: 'health', label: 'Health', path: '/health' })
  out.push({ kind: 'health', label: 'Health', path: '/healthz' })
  out.push({ kind: 'alive', label: 'Alive', path: '/alive' })
  return out
}

/** A health endpoint that answers 503 is there (and unhealthy); a page must answer below 400. */
export function answered(kind: LinkKind, status: number | null): boolean {
  if (status === null || status <= 0) return false
  if (kind === 'health' || kind === 'alive') return status !== 404 && (status < 500 || status === 503)
  return status < 400
}
