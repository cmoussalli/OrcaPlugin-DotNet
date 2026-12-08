// 10. Scaffolding: `dotnet new` templates with a picker and their options, adding projects to a
// solution, and project-to-project references.
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { SCAFFOLD_SOURCE, type ProjectInfo, type ScaffoldResult, type TemplateDetails, type TemplateInfo } from '../protocol.ts'
import { parseTemplateHelp, parseTemplateList, templateArgs, validItemName } from '../lib/templates.ts'
import { fail, rootKey, tail, type FeatureHost } from './host.ts'

const LIST_TTL_MS = 10 * 60_000
const SKIP = new Set(['bin', 'obj', 'node_modules'])

/** Files under `dir` (a few levels deep, skipping build output), as absolute paths. */
async function filesUnder(dir: string, depth = 5): Promise<Set<string>> {
  const out = new Set<string>()
  const visit = async (d: string, level: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) {
        if (level < depth && !SKIP.has(e.name) && !e.name.startsWith('.')) await visit(full, level + 1)
      } else out.add(full)
    }
  }
  await visit(dir, 0)
  return out
}

const isProjectFile = (f: string) => /\.(cs|fs|vb)proj$/i.test(f)

export class Scaffold {
  private list: { at: number; templates: TemplateInfo[]; error: string | null } | null = null
  private readonly help = new Map<string, TemplateDetails>()

  constructor(private readonly host: FeatureHost) {}

  private async root(): Promise<string> {
    return this.host.workspaceRoot()
  }

  private async run(args: string[], cwd: string, label: string): Promise<string> {
    const result = await this.host.exec(args, cwd, { source: SCAFFOLD_SOURCE }).done
    const output = `${result.stdout}\n${result.stderr}`
    if (result.code !== 0) fail('action_failed', `${label} failed: ${tail(output, 4) || `exit code ${result.code}`}`)
    return output
  }

  async templates(force = false): Promise<{ templates: TemplateInfo[]; error: string | null }> {
    if (!force && this.list && Date.now() - this.list.at < LIST_TTL_MS) return { templates: this.list.templates, error: this.list.error }
    const cwd = this.host.discovery()?.root ?? homedir()
    const result = await this.host.exec(['new', 'list', '--columns-all'], cwd, { echo: false }).done
    const templates = parseTemplateList(result.stdout)
      .sort((a, b) => a.name.localeCompare(b.name))
    const error = templates.length ? null : tail(`${result.stdout}\n${result.stderr}`, 3) || 'dotnet new list printed no templates.'
    this.list = { at: Date.now(), templates, error }
    if (force) this.help.clear()
    return { templates, error }
  }

  async template(shortName: string, language?: string | null): Promise<TemplateDetails> {
    if (!/^[\w.-]+$/.test(shortName)) fail('invalid_params', `"${shortName}" is not a template short name.`)
    if (language && !/^[\w#+]+$/.test(language)) fail('invalid_params', `"${language}" is not a template language.`)
    const key = `${shortName}|${language ?? ''}`
    const cached = this.help.get(key)
    if (cached) return cached
    const cwd = this.host.discovery()?.root ?? homedir()
    const args = ['new', shortName, '--help', ...(language ? ['-lang', language] : [])]
    const result = await this.host.exec(args, cwd, { echo: false }).done
    if (result.code !== 0) fail('action_failed', tail(`${result.stdout}\n${result.stderr}`, 3) || `dotnet new ${shortName} --help failed.`)
    const details = parseTemplateHelp(result.stdout, shortName)
    this.help.set(key, details)
    return details
  }

  async create(input: {
    shortName: string
    name: string
    outputDir: string
    language?: string | null
    options?: Record<string, string | boolean>
    solutionId?: string | null
    solutionFolder?: string | null
    referencedBy?: string[]
  }): Promise<ScaffoldResult> {
    const root = await this.root()
    const name = input.name.trim()
    if (!validItemName(name)) fail('invalid_params', `"${name}" is not a valid name. Use letters, digits, '.', '_' and '-', starting with a letter.`)
    const outputDir = path.resolve(root, input.outputDir.trim() || '.')
    const rel = path.relative(root, outputDir)
    if (rel.startsWith('..') || path.isAbsolute(rel)) fail('invalid_params', 'The output folder must be inside the workspace.')
    const details = await this.template(input.shortName, input.language)
    const args = ['new', input.shortName, '-n', name, '-o', outputDir]
    if (input.language) args.push('-lang', input.language)
    args.push(...templateArgs(details.options, input.options ?? {}))

    const release = this.host.acquire(`dotnet new ${input.shortName}`)
    const steps: string[] = []
    try {
      const before = await filesUnder(outputDir)
      await this.run(args, root, `dotnet new ${input.shortName}`)
      const created = [...(await filesUnder(outputDir))].filter((f) => !before.has(f)).sort()
      const projects = created.filter(isProjectFile)
      const project = projects[0]
      if (project && input.solutionId) {
        const sln = input.solutionId
        const folder = input.solutionFolder?.trim()
        await this.run(['sln', sln, 'add', project, ...(folder ? ['--solution-folder', folder] : [])], root, 'dotnet sln add')
        steps.push(`Added to ${path.basename(sln)}${folder ? ` (folder ${folder})` : ''}.`)
      }
      for (const from of input.referencedBy ?? []) {
        if (!project) break
        const source = this.host.project(from)
        await this.run(['add', source.id, 'reference', project], root, 'dotnet add reference')
        steps.push(`${source.name} now references ${path.basename(project, path.extname(project))}.`)
      }
      return { output: outputDir, projects, files: created.filter((f) => !isProjectFile(f)), steps }
    } finally {
      release()
      await this.host.ensureDiscovery(true).catch(() => undefined)
    }
  }

  private solution(id: string): string {
    const sln = this.host.discovery()?.solutions.find((s) => rootKey(s.id) === rootKey(id))
    if (!sln) fail('invalid_params', 'Unknown solution. Refresh the panel and try again.')
    return sln.id
  }

  async solutionAdd(solutionId: string, projectId: string, folder?: string | null): Promise<boolean> {
    const sln = this.solution(solutionId)
    const project = this.host.project(projectId)
    const f = folder?.trim()
    await this.run(['sln', sln, 'add', project.id, ...(f ? ['--solution-folder', f] : [])], path.dirname(sln), 'dotnet sln add')
    await this.host.ensureDiscovery(true)
    return true
  }

  async solutionRemove(solutionId: string, projectId: string): Promise<boolean> {
    const sln = this.solution(solutionId)
    const project = this.host.project(projectId)
    await this.run(['sln', sln, 'remove', project.id], path.dirname(sln), 'dotnet sln remove')
    await this.host.ensureDiscovery(true)
    return true
  }

  private async reread(projectId: string): Promise<ProjectInfo> {
    const d = await this.host.ensureDiscovery(true)
    return d.projects.find((p) => rootKey(p.id) === rootKey(projectId)) ?? this.host.project(projectId)
  }

  async referenceAdd(projectId: string, referenceIds: string[]): Promise<ProjectInfo> {
    const project = this.host.project(projectId)
    const refs = referenceIds.map((id) => this.host.project(id))
    if (!refs.length) fail('invalid_params', 'Pick at least one project to reference.')
    if (refs.some((r) => rootKey(r.id) === rootKey(project.id))) fail('invalid_params', 'A project cannot reference itself.')
    await this.run(['add', project.id, 'reference', ...refs.map((r) => r.id)], path.dirname(project.id), 'dotnet add reference')
    return this.reread(projectId)
  }

  async referenceRemove(projectId: string, referenceId: string): Promise<ProjectInfo> {
    const project = this.host.project(projectId)
    const ref = project.projectReferences.find((r) => rootKey(r) === rootKey(referenceId))
    if (!ref) fail('invalid_params', `${project.name} does not reference that project.`)
    await this.run(['remove', project.id, 'reference', ref], path.dirname(project.id), 'dotnet remove reference')
    return this.reread(projectId)
  }
}
