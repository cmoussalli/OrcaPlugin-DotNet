// 14. Publish: Visual Studio publish profiles (.pubxml), what each one publishes to, the
// `dotnet publish` arguments, Azure .publishsettings, FTP upload lists for curl, and GitHub
// Actions workflows. Pure functions with no Node imports: the panel uses them too.
import type { ProjectKind, PublishTarget } from '../protocol.ts'
import { decodeXml, elements, encodeXml } from './xml.ts'

/** Where Visual Studio keeps a project's profiles, relative to the project folder. */
export const PROFILES_DIR = ['Properties', 'PublishProfiles'] as const

/** The runtimes Visual Studio offers for "Target runtime". */
export const RUNTIMES = [
  'win-x64',
  'win-x86',
  'win-arm64',
  'linux-x64',
  'linux-arm64',
  'linux-arm',
  'linux-musl-x64',
  'linux-musl-arm64',
  'osx-x64',
  'osx-arm64'
]

export const TARGET_LABEL: Record<PublishTarget, string> = {
  folder: 'Folder',
  ftp: 'FTP/FTPS server',
  webdeploy: 'Web Server (IIS)',
  package: 'Web Deploy package',
  container: 'Container registry',
  'azure-webapp': 'Azure App Service',
  'azure-functions': 'Azure Functions',
  'azure-containerapp': 'Azure Container Apps',
  other: 'Other'
}

const MSBUILD_NAME = /^[A-Za-z_][\w.-]*$/

/** A profile name becomes a file name: no path characters, not ending in a dot or a space. */
export function validProfileName(name: string): boolean {
  return /^[^<>:"/\\|?*\x00-\x1f]{1,100}$/.test(name) && name.trim() === name && !/[. ]$/.test(name)
}

export const validPropertyName = (name: string): boolean => MSBUILD_NAME.test(name)

export const isTrue = (value: string | undefined): boolean => /^\s*true\s*$/i.test(value ?? '')

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const GROUP = /<PropertyGroup(\s[^>]*)?>([\s\S]*?)<\/PropertyGroup\s*>/g

/** The properties of a .pubxml's PropertyGroups without a Condition; later ones win. */
export function parsePubxml(xml: string): Record<string, string> {
  const out: Record<string, string> = {}
  const clean = xml.replace(/<!--[\s\S]*?-->/g, '')
  for (const group of clean.matchAll(GROUP)) {
    if (group[1] && /\bCondition\s*=/i.test(group[1])) continue
    for (const p of group[2].matchAll(/<([A-Za-z_][\w.-]*)(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1\s*>)/g)) out[p[1]] = decodeXml((p[2] ?? '').trim())
  }
  return out
}

const HEADER = '<?xml version="1.0" encoding="utf-8"?>\n<!--\nhttps://go.microsoft.com/fwlink/?LinkID=208121.\n-->\n'

/**
 * Writes properties into a .pubxml: each one is replaced where the first unconditioned
 * PropertyGroup has it, or added there; '' removes it. Everything else in the file stays as it
 * was. With no file yet, a new one in Visual Studio's layout.
 */
export function writePubxml(existing: string | null, props: Record<string, string>): string {
  const keys = Object.keys(props).filter(validPropertyName)
  const element = (k: string) => `<${k}>${encodeXml(props[k])}</${k}>`
  if (!existing?.trim() || !/<\/Project\s*>/.test(existing)) {
    const lines = keys.filter((k) => props[k] !== '').map((k) => `    ${element(k)}`)
    return `${HEADER}<Project>\n  <PropertyGroup>\n${lines.join('\n')}\n  </PropertyGroup>\n</Project>\n`
  }
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  // Comments are blanked (same length) so a commented-out group is never the one edited.
  const masked = existing.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length))
  let group: RegExpMatchArray | null = null
  for (const m of masked.matchAll(GROUP))
    if (!(m[1] && /\bCondition\s*=/i.test(m[1]))) {
      group = m
      break
    }
  if (!group) {
    const lines = keys.filter((k) => props[k] !== '').map((k) => `    ${element(k)}`)
    const block = `  <PropertyGroup>${eol}${lines.join(eol)}${eol}  </PropertyGroup>${eol}`
    const end = masked.search(/<\/Project\s*>\s*$/)
    return `${existing.slice(0, end)}${block}${existing.slice(end)}`
  }
  const start = group.index! + group[0].indexOf('>') + 1
  const stop = group.index! + group[0].lastIndexOf('</PropertyGroup')
  let inner = existing.slice(start, stop)
  const indent = /\n([ \t]+)</.exec(inner)?.[1] ?? '    '
  for (const k of keys) {
    const v = props[k]
    const re = new RegExp(`([ \\t]*)<${escapeRe(k)}(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</${escapeRe(k)}\\s*>)[ \\t]*(\\r?\\n)?`)
    if (re.test(inner)) inner = inner.replace(re, (_m, ind: string, nl?: string) => (v === '' ? '' : `${ind}${element(k)}${nl ?? ''}`))
    else if (v !== '') {
      const trail = /\s*$/.exec(inner)?.[0] ?? ''
      const closing = trail.includes('\n') ? trail : `${eol}  `
      inner = `${inner.slice(0, inner.length - trail.length)}${eol}${indent}${element(k)}${closing}`
    }
  }
  return `${existing.slice(0, start)}${inner}${existing.slice(stop)}`
}

/** What a profile publishes to, from the properties Visual Studio writes. */
export function publishTarget(p: Record<string, string>): PublishTarget {
  const method = (p.WebPublishMethod || p.PublishProtocol || '').trim().toLowerCase()
  const id = (p._TargetId || '').trim().toLowerCase()
  const provider = (p.PublishProvider || '').trim().toLowerCase()
  const resource = p.ResourceId || ''
  if (id.startsWith('azurecontainerapp') || /\/containerApps\//i.test(resource)) return 'azure-containerapp'
  if (method === 'msdeploy') return 'webdeploy'
  if (method === 'package') return 'package'
  if (method === 'ftp') return 'ftp'
  if (method === 'container' || /container|dockerhub|docker$/.test(id)) return 'container'
  if (id.startsWith('azurefunction') || provider === 'azurefunctions') return 'azure-functions'
  if (id.startsWith('azurewebapp') || id.startsWith('azureappservice') || method === 'zipdeploy' || method === 'onedeploy' || provider === 'azurewebsite')
    return 'azure-webapp'
  if (method === 'filesystem' || id === 'folder' || (!method && (p.PublishDir || p.PublishUrl))) return 'folder'
  return 'other'
}

export type PublishSettings = {
  configuration: string
  /** '' when the project's own framework is used. */
  targetFramework: string
  /** '' for a portable (framework-dependent, any OS) publish. */
  runtime: string
  selfContained: boolean
  singleFile: boolean
  readyToRun: boolean
  trimmed: boolean
}

export function settingsOf(p: Record<string, string>): PublishSettings {
  return {
    configuration: (p.Configuration || p.LastUsedBuildConfiguration || 'Release').trim(),
    targetFramework: (p.TargetFramework || '').trim(),
    runtime: (p.RuntimeIdentifier || '').trim(),
    selfContained: isTrue(p.SelfContained),
    singleFile: isTrue(p.PublishSingleFile),
    readyToRun: isTrue(p.PublishReadyToRun),
    trimmed: isTrue(p.PublishTrimmed)
  }
}

const isUrl = (s: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s)
const isAbsolute = (s: string) => /^[A-Za-z]:[\\/]|^[\\/]/.test(s)

/** Joins a relative path onto a folder and folds `.` and `..`, keeping the folder's separators. */
export function joinPath(dir: string, rel: string): string {
  const sep = dir.includes('\\') || /^[A-Za-z]:/.test(dir) ? '\\' : '/'
  const full = isAbsolute(rel) ? rel : `${dir.replace(/[\\/]+$/, '')}${sep}${rel}`
  const unc = /^[\\/]{2}/.test(full)
  const parts: string[] = []
  for (const part of full.split(/[\\/]+/)) {
    if (part === '.' || (part === '' && parts.length)) continue
    if (part === '..' && parts.length > 1) parts.pop()
    else parts.push(part)
  }
  return `${unc ? sep : ''}${parts.join(sep)}`
}

/** `$(Configuration)`, `$(TargetFramework)`, `$(RuntimeIdentifier)` and the project folder in a path. */
export function expandProps(value: string, vars: Record<string, string>): string {
  return value.replace(/\$\(([\w.]+)\)/g, (m, name: string) => {
    const key = Object.keys(vars).find((k) => k.toLowerCase() === name.toLowerCase())
    return key === undefined ? m : vars[key]
  })
}

export const defaultPublishDir = (configuration: string, tfm: string, runtime: string): string =>
  `bin\\${configuration}\\${tfm}\\${runtime ? `${runtime}\\` : ''}publish\\`

/** The folder a Folder profile writes to, as written (relative to the project, or absolute). */
export function folderOf(p: Record<string, string>, defaultTfm: string): string {
  const s = settingsOf(p)
  const url = (p.PublishUrl || '').trim()
  return (p.PublishDir || '').trim() || (url && !isUrl(url) ? url : '') || defaultPublishDir(s.configuration, s.targetFramework || defaultTfm, s.runtime)
}

/** The property a Folder profile keeps its location in: VS writes PublishUrl for web projects. */
export const folderKey = (p: Record<string, string>): 'PublishDir' | 'PublishUrl' =>
  p.PublishDir || !(p.PublishUrl && !isUrl(p.PublishUrl)) ? 'PublishDir' : 'PublishUrl'

/** The absolute folder a Folder profile writes to. */
export function resolveFolder(p: Record<string, string>, projectDir: string, defaultTfm: string): string {
  const s = settingsOf(p)
  const vars = {
    Configuration: s.configuration,
    TargetFramework: s.targetFramework || defaultTfm,
    RuntimeIdentifier: s.runtime,
    MSBuildProjectDirectory: projectDir,
    ProjectDir: `${projectDir}${projectDir.includes('\\') ? '\\' : '/'}`
  }
  return joinPath(projectDir, expandProps(folderOf(p, defaultTfm), vars))
}

/**
 * `dotnet publish` with the profile. `stage` publishes into `publishDir` and turns the profile's
 * own method off, for targets Orca Dot Net deploys itself (folder, FTP, Azure through the Azure CLI);
 * `native` lets the SDK run the method (Web Deploy, packages, containers, zip deploy).
 */
export function publishArgs(o: {
  project: string
  profileFile: string
  properties: Record<string, string>
  mode: 'stage' | 'native'
  publishDir?: string
  extra?: string[]
}): string[] {
  const s = settingsOf(o.properties)
  const args = ['publish', o.project, `-p:PublishProfile=${o.profileFile}`, '-c', s.configuration]
  if (s.targetFramework) args.push('-f', s.targetFramework)
  if (s.runtime) args.push('-r', s.runtime)
  if (o.mode === 'stage') args.push('-p:WebPublishMethod=', `-p:PublishDir=${(o.publishDir ?? '').replace(/[\\/]+$/, '')}/`)
  args.push('-nologo', '--property:GenerateFullPaths=true', ...(o.extra ?? []))
  return args
}

// ---------------------------------------------------------------- containers

export type ContainerSettings = { registry: string; repository: string; tags: string[]; method: 'sdk' | 'dockerfile' }

export const hostOf = (url: string): string => url.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '')

export const imageName = (name: string): string => name.toLowerCase().replace(/[^a-z0-9._/-]+/g, '-').replace(/^[._/-]+/, '') || 'app'

/** Registry, repository and tags of a container profile (the SDK's names, or Visual Studio's). */
export function containerOf(p: Record<string, string>, projectName: string): ContainerSettings {
  const tags = (p.ContainerImageTags || p.ContainerImageTag || p.PublishImageTag || 'latest')
    .split(/[;,\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
  return {
    registry: hostOf(p.ContainerRegistry || p.RegistryUrl || ''),
    repository: (p.ContainerRepository || p.ContainerImageName || imageName(projectName)).trim(),
    tags: tags.length ? tags : ['latest'],
    method: /docker/i.test(p.ContainerPublishMethod || '') ? 'dockerfile' : 'sdk'
  }
}

export const imageRef = (c: ContainerSettings, tag = c.tags[0]): string => `${c.registry ? `${c.registry}/` : ''}${c.repository}:${tag}`

/** The SDK's container properties as global properties (`;` escaped so the tags stay one value). */
export const containerArgs = (c: ContainerSettings): string[] => [
  `-p:ContainerRegistry=${c.registry}`,
  `-p:ContainerRepository=${c.repository}`,
  `-p:ContainerImageTags=${c.tags.join('%3B')}`
]

// ---------------------------------------------------------------- Azure

export type AzureTarget = { subscription: string | null; resourceGroup: string; name: string; slot: string | null }

/** The app a profile deploys to, from its ResourceId (or its Kudu URL and ResourceGroup). */
export function azureTargetOf(p: Record<string, string>): AzureTarget {
  const id = p.ResourceId || ''
  const sub = /\/subscriptions\/([^/]+)/i.exec(id)?.[1] ?? null
  const rg = /\/resourceGroups\/([^/]+)/i.exec(id)?.[1] ?? p.ResourceGroup ?? ''
  const site = /\/(?:sites|containerApps)\/([^/]+)(?:\/slots\/([^/]+))?/i.exec(id)
  const kudu = /^(?:https?:\/\/)?([^./]+)\.scm\./i.exec(p.PublishUrl || p.MSDeployServiceURL || '')?.[1]
  return { subscription: sub && sub !== '-' ? sub : null, resourceGroup: rg, name: site?.[1] ?? kudu ?? '', slot: site?.[2] ?? null }
}

/** A ResourceId for an app typed in by hand (the subscription is left out when unknown). */
export function resourceIdOf(kind: 'site' | 'containerapp', t: AzureTarget): string {
  const provider = kind === 'containerapp' ? 'Microsoft.App/containerApps' : 'Microsoft.Web/sites'
  return `${t.subscription ? `/subscriptions/${t.subscription}` : ''}/resourceGroups/${t.resourceGroup}/providers/${provider}/${t.name}${t.slot && kind === 'site' ? `/slots/${t.slot}` : ''}`
}

/** Azure's `.publishsettings`: one entry per publish method (Web Deploy, FTP, Zip Deploy). */
export type PublishSettingsEntry = {
  profileName: string
  method: string
  publishUrl: string
  site: string
  userName: string
  password: string
  destinationAppUrl: string
  ftpPassiveMode: boolean
}

export function parsePublishSettings(xml: string): PublishSettingsEntry[] {
  return elements(xml, 'publishProfile').map(({ attrs: a }) => ({
    profileName: a.profileName ?? '',
    method: a.publishMethod ?? '',
    publishUrl: a.publishUrl ?? '',
    site: a.msdeploySite ?? '',
    userName: a.userName ?? '',
    password: a.userPWD ?? '',
    destinationAppUrl: a.destinationAppUrl ?? '',
    ftpPassiveMode: !/^false$/i.test(a.ftpPassiveMode ?? 'true')
  }))
}

const safeName = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-').replace(/[. ]+$/, '').slice(0, 90) || 'Profile'

/** The profiles Visual Studio's "Import Profile" makes from a .publishsettings file. */
export function profilesFromPublishSettings(entries: PublishSettingsEntry[]): { name: string; properties: Record<string, string>; password: string }[] {
  const out: { name: string; properties: Record<string, string>; password: string }[] = []
  for (const e of entries) {
    if (/readonly/i.test(e.profileName)) continue
    const site = e.site || e.profileName.replace(/\s*-\s*[^-]*$/, '')
    const common = { LastUsedBuildConfiguration: 'Release', Configuration: 'Release', LastUsedPlatform: 'Any CPU', SiteUrlToLaunchAfterPublish: e.destinationAppUrl, LaunchSiteAfterPublish: 'true', UserName: e.userName, _SavePWD: 'true' }
    const method = e.method.toLowerCase()
    if (method === 'msdeploy')
      out.push({
        name: safeName(`${site} - Web Deploy`),
        password: e.password,
        properties: { WebPublishMethod: 'MSDeploy', PublishProvider: 'AzureWebSite', ...common, MSDeployServiceURL: e.publishUrl, DeployIisAppPath: site, MSDeployPublishMethod: 'WMSVC', SkipExtraFilesOnServer: 'true', EnableMSDeployBackup: 'true', _TargetId: 'AzureWebDeploy' }
      })
    else if (method === 'ftp')
      out.push({
        name: safeName(`${site} - FTP`),
        password: e.password,
        properties: { WebPublishMethod: 'FTP', PublishProvider: 'FTP', ...common, PublishUrl: e.publishUrl, FtpPassiveMode: e.ftpPassiveMode ? 'True' : 'False', _TargetId: 'FTP' }
      })
    else if (method === 'zipdeploy')
      out.push({
        name: safeName(`${site} - Zip Deploy`),
        password: e.password,
        properties: { WebPublishMethod: 'ZipDeploy', PublishProvider: 'AzureWebSite', ...common, PublishUrl: `https://${hostOf(e.publishUrl).replace(/:443$/, '')}/`, _TargetId: 'AzureWebApp' }
      })
  }
  return out
}

// ---------------------------------------------------------------- FTP

export type FtpTarget = { base: string; tls: boolean; display: string }

/** The FTP folder files go to: `ftps://` means explicit TLS (AUTH TLS), as Azure uses. */
export function ftpTarget(publishUrl: string, sitePath = ''): FtpTarget | null {
  const m = /^(?:(ftps?):\/\/)?([^/\s]+)(\/[^\s]*)?$/i.exec(publishUrl.trim())
  if (!m) return null
  // A host name or address with an optional port: nothing curl's config syntax could read differently.
  if (!/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(m[2])) return null
  const tls = (m[1] ?? '').toLowerCase() === 'ftps'
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s)
    } catch {
      return s
    }
  }
  const segments = [...(m[3] ?? '').split('/'), ...sitePath.split(/[\\/]/)].filter(Boolean).map((s) => encodeURIComponent(decode(s)))
  const base = `ftp://${m[2]}/${segments.map((s) => `${s}/`).join('')}`
  return { base, tls, display: `${tls ? 'ftps' : 'ftp'}://${m[2]}/${segments.map(decode).join('/')}` }
}

/**
 * A double-quoted curl config value. Line breaks and NULs are refused: a profile's `<UserName>`
 * (or a file name) holding `&#10;` would otherwise end the line and add curl directives of its own.
 */
export function curlQuote(s: string): string {
  if (/[\r\n\0]/.test(s)) throw new Error('A user name, password, path or URL for the FTP upload contains a line break or NUL character, which is not allowed.')
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * A curl config that uploads every file over one connection, creating folders as needed. The
 * password stays in this file (deleted afterwards), never on a command line. Each finished
 * upload prints `uploaded <url>`.
 */
export function curlFtpConfig(o: { base: string; files: { local: string; rel: string }[]; user: string; password: string; tls: boolean; passive: boolean }): string {
  const lines = [
    `user = ${curlQuote(`${o.user}:${o.password}`)}`,
    'ftp-create-dirs',
    'silent',
    'show-error',
    'write-out = "uploaded %{url_effective}\\n"'
  ]
  if (o.tls) lines.push('ssl-reqd')
  if (!o.passive) lines.push('ftp-port = "-"')
  for (const f of o.files) {
    lines.push(`upload-file = ${curlQuote(f.local)}`)
    lines.push(`url = ${curlQuote(o.base + f.rel.split('/').map(encodeURIComponent).join('/'))}`)
  }
  return `${lines.join('\n')}\n`
}

// ---------------------------------------------------------------- new profiles

/** The properties of a new profile, as Visual Studio's Publish wizard writes them. */
export function newProfileProperties(target: PublishTarget, o: { kind: ProjectKind; tfm: string; projectName: string; variant?: string }): Record<string, string> {
  const web = ['web', 'blazor'].includes(o.kind)
  const base: Record<string, string> = { Configuration: 'Release', LastUsedBuildConfiguration: 'Release', LastUsedPlatform: 'Any CPU', Platform: 'Any CPU', TargetFramework: o.tfm }
  switch (target) {
    case 'folder':
      return web
        ? { ...base, WebPublishMethod: 'FileSystem', PublishProvider: 'FileSystem', PublishUrl: defaultPublishDir('Release', o.tfm, ''), DeleteExistingFiles: 'false', ExcludeApp_Data: 'false', LaunchSiteAfterPublish: 'false', _TargetId: 'Folder' }
        : { ...base, PublishProtocol: 'FileSystem', PublishDir: defaultPublishDir('Release', o.tfm, ''), _TargetId: 'Folder' }
    case 'ftp':
      return { ...base, WebPublishMethod: 'FTP', PublishProvider: 'FTP', PublishUrl: '', FtpSitePath: '', FtpPassiveMode: 'True', UserName: '', _SavePWD: 'true', LaunchSiteAfterPublish: 'false', _TargetId: 'FTP' }
    case 'webdeploy':
      return {
        ...base,
        WebPublishMethod: 'MSDeploy',
        MSDeployServiceURL: '',
        DeployIisAppPath: 'Default Web Site',
        MSDeployPublishMethod: 'WMSVC',
        AllowUntrustedCertificate: 'false',
        SkipExtraFilesOnServer: 'true',
        EnableMSDeployBackup: 'false',
        UserName: '',
        _SavePWD: 'true',
        LaunchSiteAfterPublish: 'false',
        _TargetId: 'IISWebDeploy'
      }
    case 'package':
      return { ...base, WebPublishMethod: 'Package', PackageLocation: `bin\\Release\\${o.tfm}\\package\\${o.projectName}.zip`, PackageAsSingleFile: 'true', DeployIisAppPath: 'Default Web Site', _TargetId: 'IISWebDeployPackage' }
    case 'container': {
      const variant = o.variant ?? 'registry'
      const ids: Record<string, string> = { acr: 'AzureContainerRegistry', dockerhub: 'DockerHub', registry: 'ContainerRegistry', local: 'Docker' }
      return {
        ...base,
        WebPublishMethod: 'Container',
        ContainerPublishMethod: 'NetSdk',
        ContainerRegistry: variant === 'dockerhub' ? 'docker.io' : '',
        ContainerRepository: '',
        ContainerImageTags: 'latest',
        UserName: '',
        _TargetId: ids[variant] ?? 'ContainerRegistry'
      }
    }
    case 'azure-webapp':
    case 'azure-functions': {
      const linux = o.variant === 'linux'
      const id = target === 'azure-functions' ? (linux ? 'AzureFunctionsLinux' : 'AzureFunctions') : linux ? 'AzureWebAppLinux' : 'AzureWebApp'
      return { ...base, WebPublishMethod: 'ZipDeploy', PublishProvider: 'AzureWebSite', ResourceId: '', PublishUrl: '', SiteUrlToLaunchAfterPublish: '', LaunchSiteAfterPublish: 'true', _TargetId: id }
    }
    case 'azure-containerapp':
      return { ...base, WebPublishMethod: 'Container', ContainerPublishMethod: 'NetSdk', ResourceId: '', ContainerRegistry: '', ContainerRepository: '', ContainerImageTags: 'latest', SiteUrlToLaunchAfterPublish: '', _TargetId: 'AzureContainerApps' }
    default:
      return base
  }
}

/** The name Visual Studio gives a new profile of a target, made unique among `taken`. */
export function defaultProfileName(target: PublishTarget, taken: string[]): string {
  const stem: Record<PublishTarget, string> = {
    folder: 'FolderProfile',
    ftp: 'FTPProfile',
    webdeploy: 'IISProfile',
    package: 'IISPackageProfile',
    container: 'ContainerProfile',
    'azure-webapp': 'AzureAppServiceProfile',
    'azure-functions': 'AzureFunctionsProfile',
    'azure-containerapp': 'AzureContainerAppsProfile',
    other: 'Profile'
  }
  const lower = new Set(taken.map((t) => t.toLowerCase()))
  let name = stem[target]
  for (let i = 1; lower.has(name.toLowerCase()); i++) name = `${stem[target]}${i}`
  return name
}

/** Whether publishing needs a password: Web Deploy, FTP, zip deploy with credentials, a registry user. */
export function needsPassword(target: PublishTarget, p: Record<string, string>): boolean {
  if (target === 'webdeploy' || target === 'ftp') return !!p.UserName?.trim()
  if (target === 'container' || target === 'azure-containerapp') return !!p.UserName?.trim()
  return false
}

// ---------------------------------------------------------------- GitHub Actions

const gh = (expr: string) => `\${{ ${expr} }}`

/**
 * A .pubxml value on one line, with GitHub expression openers defused: `${{` in a profile value
 * would otherwise be evaluated by Actions before the shell or YAML ever sees it.
 */
const oneLine = (s: string) => s.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').replace(/\$\{\{/g, '$ {{')
/** A YAML double-quoted scalar (JSON strings are valid YAML). */
export const yamlString = (s: string): string => JSON.stringify(oneLine(s))
/** A bash single-quoted word: nothing inside is expanded. */
export const bashWord = (s: string): string => `'${oneLine(s).replace(/'/g, `'\\''`)}'`

/** `net8.0` → `8.0.x` for actions/setup-dotnet. */
export function dotnetVersionOf(tfm: string): string {
  const m = /^net(?:coreapp)?(\d+)\.(\d+)/i.exec(tfm)
  return m ? `${m[1]}.${m[2]}.x` : '8.0.x'
}

/** A workflow that publishes like the profile on every push to main (and by hand). */
export function githubWorkflow(o: {
  profileName: string
  profileRel: string
  projectName: string
  projectRel: string
  target: PublishTarget
  properties: Record<string, string>
  tfm: string
}): string {
  const s = settingsOf(o.properties)
  const tfm = s.targetFramework || o.tfm
  const windows = /^win/.test(s.runtime) || o.target === 'webdeploy' || o.target === 'package'
  // Profile values are untrusted text: YAML scalars are quoted, and `run:` steps use bash with the
  // values either in environment variables ("$PROJECT") or single-quoted, never pasted into a script.
  const flags = [
    ...(s.targetFramework ? ['-f', s.targetFramework] : []),
    ...(s.runtime ? ['-r', s.runtime, '--self-contained', String(s.selfContained)] : []),
    ...(s.singleFile ? ['-p:PublishSingleFile=true'] : []),
    ...(s.readyToRun ? ['-p:PublishReadyToRun=true'] : []),
    ...(s.trimmed ? ['-p:PublishTrimmed=true'] : [])
  ]
    .map((a) => (/^[\w.:=+-]+$/.test(a) ? a : bashWord(a)))
    .join(' ')
  const publish = `dotnet publish "$PROJECT" -c "$CONFIGURATION" -o "$RUNNER_TEMP/publish"${flags ? ` ${flags}` : ''}`
  const head = [
    `# Generated by Orca Dot Net from the publish profile "${oneLine(o.profileName)}" (${oneLine(o.profileRel)}).`,
    `name: ${yamlString(`Publish ${o.projectName} (${o.profileName})`)}`,
    '',
    'on:',
    '  push:',
    '    branches: [ main ]',
    '  workflow_dispatch:',
    '',
    'env:',
    `  PROJECT: ${yamlString(o.projectRel)}`,
    `  CONFIGURATION: ${yamlString(s.configuration)}`,
    `  DOTNET_VERSION: ${dotnetVersionOf(tfm)}`,
    '',
    'defaults:',
    '  run:',
    '    shell: bash',
    '',
    'jobs:',
    '  publish:',
    `    runs-on: ${windows ? 'windows-latest' : 'ubuntu-latest'}`,
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-dotnet@v4',
    '        with:',
    `          dotnet-version: ${gh('env.DOTNET_VERSION')}`
  ]
  const steps: string[] = []
  const container = o.target === 'container' || o.target === 'azure-containerapp'
  if (!container) steps.push('      - name: Publish', `        run: ${yamlString(publish)}`)
  switch (o.target) {
    case 'azure-webapp': {
      const t = azureTargetOf(o.properties)
      steps.push(
        '      # Add the app\'s publish profile (Azure portal: Download publish profile) as this secret.',
        '      - name: Deploy to Azure App Service',
        '        uses: azure/webapps-deploy@v3',
        '        with:',
        `          app-name: ${yamlString(t.name || '<app name>')}`,
        ...(t.slot ? [`          slot-name: ${yamlString(t.slot)}`] : []),
        `          publish-profile: ${gh('secrets.AZURE_WEBAPP_PUBLISH_PROFILE')}`,
        `          package: ${gh('runner.temp')}/publish`
      )
      break
    }
    case 'azure-functions': {
      const t = azureTargetOf(o.properties)
      steps.push(
        '      # Add the function app\'s publish profile (Azure portal: Download publish profile) as this secret.',
        '      - name: Deploy to Azure Functions',
        '        uses: Azure/functions-action@v1',
        '        with:',
        `          app-name: ${yamlString(t.name || '<app name>')}`,
        ...(t.slot ? [`          slot-name: ${yamlString(t.slot)}`] : []),
        `          package: ${gh('runner.temp')}/publish`,
        `          publish-profile: ${gh('secrets.AZURE_FUNCTIONAPP_PUBLISH_PROFILE')}`
      )
      break
    }
    case 'container':
    case 'azure-containerapp': {
      const c = containerOf(o.properties, o.projectName)
      if (o.target === 'azure-containerapp')
        steps.push(
          '      # A service principal with access to the container app and the registry (az ad sp create-for-rbac --sdk-auth).',
          '      - uses: azure/login@v2',
          '        with:',
          `          creds: ${gh('secrets.AZURE_CREDENTIALS')}`
        )
      if (c.registry && /\.azurecr\.io$/i.test(c.registry) && o.target === 'azure-containerapp')
        steps.push('      - name: Sign in to the registry', `        run: ${yamlString(`az acr login --name ${bashWord(c.registry.replace(/\.azurecr\.io$/i, ''))}`)}`)
      else if (c.registry)
        steps.push(
          '      - uses: docker/login-action@v3',
          '        with:',
          `          registry: ${yamlString(c.registry)}`,
          `          username: ${gh('secrets.REGISTRY_USERNAME')}`,
          `          password: ${gh('secrets.REGISTRY_PASSWORD')}`
        )
      steps.push(
        '      - name: Publish the container image',
        `        run: ${yamlString(`dotnet publish "$PROJECT" -c "$CONFIGURATION" --os linux -t:PublishContainer ${containerArgs(c).map((a) => bashWord(a.replace('%3B', ';'))).join(' ')}`)}`
      )
      if (o.target === 'azure-containerapp') {
        const t = azureTargetOf(o.properties)
        const update = `az containerapp update --name ${bashWord(t.name || '<app>')} --resource-group ${bashWord(t.resourceGroup || '<group>')} --image ${bashWord(imageRef(c))}`
        steps.push('      - name: Deploy to Azure Container Apps', `        run: ${yamlString(update)}`)
      }
      break
    }
    default:
      steps.push(
        ...(o.target === 'ftp' || o.target === 'webdeploy' ? [`      # Orca Dot Net publishes this profile (${TARGET_LABEL[o.target]}) from Orca; this job keeps the output as an artifact.`] : []),
        '      - uses: actions/upload-artifact@v4',
        '        with:',
        `          name: ${yamlString(imageName(o.projectName))}`,
        `          path: ${gh('runner.temp')}/publish`
      )
  }
  return `${[...head, ...steps].join('\n')}\n`
}
