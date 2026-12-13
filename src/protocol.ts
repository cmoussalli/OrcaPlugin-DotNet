// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// Everything here is plain JSON so it crosses the panel/worker boundary unchanged.

export type ProjectKind =
  | 'web'
  | 'blazor'
  | 'maui'
  | 'desktop'
  | 'console'
  | 'worker'
  | 'aspire'
  | 'test'
  | 'library'
  | 'unknown'

export type LaunchProfile = {
  name: string
  commandName: string
  applicationUrl?: string
  /** The page to open first: a path relative to the app's URL, or an absolute URL. */
  launchUrl?: string
  environment?: string
  /** The profile's `environmentVariables`, as written. */
  environmentVariables: Record<string, string>
  /** Arguments the profile passes to the app. */
  commandLineArgs?: string
  /** `dotnet run --launch-profile` only honours `Project` profiles. */
  runnable: boolean
}

export type ProjectInfo = {
  /** Absolute path of the project file; the id everywhere. */
  id: string
  name: string
  /** Path relative to the workspace root, with forward slashes. Prefs are keyed by it. */
  relPath: string
  language: 'csharp' | 'fsharp' | 'vb'
  kind: ProjectKind
  sdk: string
  targetFrameworks: string[]
  outputType: string
  launchProfiles: LaunchProfile[]
  runnable: boolean
  /** PackageReference ids in the project file (versions live in the NuGet window). */
  packages: string[]
  /** `<UserSecretsId>`, when the project has one. */
  userSecretsId: string | null
  /** Absolute paths of the projects it references (`<ProjectReference>`). */
  projectReferences: string[]
  /** MAUI: `<ApplicationId>`, the Android package name (left out when absent or built from properties). */
  applicationId?: string
}

export type SolutionInfo = {
  id: string
  name: string
  relPath: string
  projectIds: string[]
  /** Solution folder of each project that sits in one ("src", "src/api"), by project id. */
  folders: Record<string, string>
  /** Solution Items: files the solution lists (absolute paths) and the solution folder holding each. */
  items: { file: string; folder: string }[]
}

/** A GitHub Actions workflow in `.github/workflows`. */
export type WorkflowInfo = { file: string; relPath: string; name: string | null }

/** A file or folder the Solution Explorer shows under a project or the workspace. */
export type FileEntry = { name: string; path: string; dir: boolean }

export type Discovery = {
  root: string
  workspaceId: string | null
  workspaceName: string
  solutions: SolutionInfo[]
  projects: ProjectInfo[]
  /** Project ids not listed in any solution. */
  looseProjectIds: string[]
  workflows: WorkflowInfo[]
  scannedAt: number
  warnings: string[]
}

/** waiting: under dotnet watch, the app exited or crashed and the watcher waits for a change. */
export type RunStatus = 'building' | 'running' | 'waiting' | 'stopping' | 'stopped' | 'exited' | 'crashed'

/** Statuses with a dotnet process still alive. */
export const LIVE_STATUSES: readonly RunStatus[] = ['building', 'running', 'waiting', 'stopping']

export type RunInfo = {
  projectId: string
  projectName: string
  root: string
  status: RunStatus
  pid: number | null
  startedAt: number
  /** When the app reported it was up (or produced its first non-build output). */
  readyAt: number | null
  endedAt: number | null
  exitCode: number | null
  profile: string | null
  watch: boolean
  configuration: string
  runtime: string
  urls: string[]
  /** First error line seen, for a crashed run. */
  lastError: string | null
  command: string
  /** The Aspire dashboard login URL an AppHost printed. */
  dashboardUrl: string | null
  /** Added to the launch profile ports because this worktree is not the main checkout (13). */
  portOffset: number
  /** The Orca workspace (worktree) the run belongs to. */
  worktree: string | null
  /** MAUI: where it runs, such as "Android · Pixel 7 (emulator-5554)" or "Windows Machine". */
  target?: string
}

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'critical' | 'none'

export type LogLine = {
  seq: number
  at: number
  stream: 'out' | 'err' | 'sys'
  level: LogLevel
  text: string
  category?: string
  /** A continuation of the previous entry (stack trace, indented message body). */
  cont?: boolean
}

export type Diagnostic = {
  severity: 'error' | 'warning'
  code: string
  message: string
  file: string | null
  line: number | null
  column: number | null
  project: string | null
}

export type BuildAction = 'build' | 'rebuild' | 'clean' | 'restore' | 'format-check' | 'format-fix'

export type BuildRecord = {
  id: string
  root: string
  target: string
  targetName: string
  action: BuildAction
  configuration: string
  startedAt: number
  durationMs: number | null
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  errors: number
  warnings: number
  command: string
}

export type RunGroup = {
  name: string
  /** Project paths relative to the workspace root, so a group works in every worktree. */
  projects: string[]
}

export type Prefs = {
  configuration: 'Debug' | 'Release'
  runtime: string
  favorites: string[]
  startup: string[]
  groups: RunGroup[]
  profileByProject: Record<string, string>
  watchByProject: Record<string, boolean>
  /** EF Core: the migrations project and startup project (relative paths), and the DbContext. */
  efProject: string
  efStartup: string
  efContext: string
  /** The http-client.env.json environment .http requests use. */
  httpEnv: string
  /** Collect code coverage (coverlet) when running tests. */
  coverage: boolean
  /** 13. Give each worktree of a repository its own ports. */
  worktreePorts: boolean
  /** Ports added per worktree slot. */
  portStep: number
  /** MAUI: the target framework to run, by project path (`net9.0-android`, `net9.0-windows10.0.19041.0`). */
  mauiFramework: Record<string, string>
  /** The Android target: an adb serial, `avd:<name>` for an emulator to boot, or '' for adb's only device. */
  androidDevice: string
  /** The iOS simulator UDID ('' for the default one). */
  appleDevice: string
  /** Run Windows MAUI apps unpackaged (`WindowsPackageType=None`), which `dotnet run` needs. */
  mauiUnpackaged: boolean
  /** Follow an Android app's logcat in its Output after it is deployed, until the app ends. */
  mauiLogcat: boolean
  /** Wireless ADB endpoints (host:port) connected before, newest first. */
  adbRecent: string[]
}

export type PinnedEntry = {
  source: string
  seq: number
  at: number
  level: LogLevel
  text: string
}

export type DotnetState = {
  runs: RunInfo[]
  builds: BuildRecord[]
  diagnostics: Diagnostic[]
  /** The build (or run) the diagnostics came from. */
  diagnosticsFrom: string | null
  /** A test run, package change or EF command holding the build lock, by label. */
  job: string | null
}

export type Snapshot = DotnetState & {
  discovery: Discovery | null
  /** Why discovery is null: no workspace, a remote workspace, no dotnet... */
  problem: string | null
  prefs: Prefs
  pins: PinnedEntry[]
  /** The focused worktree's port slot (13). */
  ports: PortInfo | null
}

export type PortInfo = {
  /** 0 for the main checkout; 1, 2, … for the other worktrees of the repository. */
  slot: number
  /** What is added to every launch profile port; 0 for slot 0 or when the feature is off. */
  offset: number
  worktree: string
}

export type OsProcess = {
  pid: number
  ppid: number
  name: string
  commandLine: string
  /** Build servers (MSBuild node reuse, VBCSCompiler, Razor) are expected to linger. */
  buildServer: boolean
}

/**
 * What a running .NET process is: an app (an apphost .exe or `dotnet App.dll`), the `dotnet run` /
 * `dotnet watch` launcher above one, another SDK command (build, test, restore…), or a build server.
 */
export type DotnetAppKind = 'app' | 'launcher' | 'sdk' | 'build-server'

/** A running .NET process with the TCP ports it listens on (the Running Apps window). */
export type DotnetApp = {
  pid: number
  ppid: number
  name: string
  /** The executable's full path, when the OS tells (it does not for some elevated processes). */
  exe: string
  commandLine: string
  kind: DotnetAppKind
  /** TCP ports it listens on, ascending. */
  ports: number[]
  /** Working set in bytes, when known. */
  memory: number | null
  /** Start time (ms since the epoch), when known. */
  startedAt: number | null
  /** The workspace project it belongs to (by its executable or command line), if any. */
  projectId: string | null
  projectName: string | null
  /** The worktree folder of that project. */
  root: string | null
  /** The project whose run Orca Dot Net started this process for (it or one of its parents). */
  runProjectId: string | null
}

/** Logs for the build output; run logs use the project id as their source. */
export const BUILD_SOURCE = 'build'
/** Output of test runs, package commands and EF Core commands. */
export const TEST_SOURCE = 'tests'
export const NUGET_SOURCE = 'nuget'
export const EF_SOURCE = 'ef'
export const SCAFFOLD_SOURCE = 'scaffold'
export const DOCKER_SOURCE = 'docker'
export const DIAG_SOURCE = 'diagnostics'
/** Log source of a container's `docker logs`. */
export const containerSource = (name: string): string => `container:${name}`

export type SendResult = { sent: boolean; agent: string | null; reason?: string }

// ------------------------------------------------------------------ 5. URLs and endpoints

export type LinkKind = 'app' | 'swagger' | 'scalar' | 'openapi' | 'health' | 'alive' | 'dashboard'

export type ProbeLink = {
  kind: LinkKind
  label: string
  url: string
  /** HTTP status of a GET, or null when nothing answered. */
  status: number | null
  ok: boolean
}

export type HttpRequestDef = {
  index: number
  /** `# @name` of the request, or the comment after its `###` separator. */
  name: string | null
  method: string
  /** As written, variables unresolved. */
  url: string
  /** 1-based line of the request line. */
  line: number
  headers: [string, string][]
  body: string
}

export type HttpFile = {
  file: string
  relPath: string
  /** The project whose folder holds it, if any. */
  projectId: string | null
  variables: Record<string, string>
  requests: HttpRequestDef[]
  /** Environments of the http-client.env.json files beside it or above it. */
  environments: string[]
}

export type HttpResponse = {
  method: string
  url: string
  status: number
  statusText: string
  headers: [string, string][]
  body: string
  truncated: boolean
  size: number
  durationMs: number
  error: string | null
  requestHeaders: [string, string][]
  requestBody: string
}

// ------------------------------------------------------------------ 6. Testing

export type TestOutcome = 'passed' | 'failed' | 'skipped' | 'notrun' | 'running'

export type TestCase = {
  /** projectId + '::' + fullName. */
  key: string
  projectId: string
  /** The name the adapter lists; theories carry their arguments. */
  fullName: string
  /** Namespace.Class.Method without arguments: what `--filter FullyQualifiedName=` matches. */
  filterName: string
  outcome: TestOutcome
  durationMs: number | null
  message: string | null
  stackTrace: string | null
  stdout: string | null
  location: { file: string; line: number } | null
}

export type TestProjectState = {
  projectId: string
  projectName: string
  discoveredAt: number | null
  error: string | null
}

export type TestRunRecord = {
  id: string
  startedAt: number
  durationMs: number | null
  status: 'running' | 'passed' | 'failed' | 'cancelled' | 'error'
  scope: string
  passed: number
  failed: number
  skipped: number
  total: number
  coverage: boolean
  error: string | null
}

export type CoverageEntry = {
  name: string
  lineRate: number
  branchRate: number
  linesCovered: number
  linesValid: number
}

export type CoverageReport = CoverageEntry & { at: number; packages: CoverageEntry[] }

export type TestState = {
  root: string | null
  projects: TestProjectState[]
  tests: TestCase[]
  discovering: boolean
  /** The run in progress. */
  run: TestRunRecord | null
  history: TestRunRecord[]
  coverage: CoverageReport | null
}

// ------------------------------------------------------------------ 7. NuGet

export type PackageRef = {
  id: string
  projectId: string
  requested: string | null
  resolved: string | null
  /** From `--outdated`; null until checked, or when it is the latest. */
  latest: string | null
  vulnerabilities: { severity: string; advisoryUrl: string }[]
  frameworks: string[]
  /** The version comes from Directory.Packages.props. */
  central: boolean
}

export type CentralPackages = { file: string; relPath: string; versions: Record<string, string> }

/** Where a NuGet.Config sits: the workspace folder, a folder above it, the user's, or machine-wide. */
export type NugetConfigScope = 'workspace' | 'parent' | 'user' | 'machine'

/** A package source from the NuGet.Config files that apply to the workspace. */
export type NugetSource = {
  name: string
  /** As written in the config: a URL, or a folder (relative paths resolved). */
  url: string
  enabled: boolean
  /** The config that defines it (the closest one when several do). */
  file: string
  /** `file` for display: relative to the workspace, or with `~` for the home folder. */
  configPath: string
  scope: NugetConfigScope
  protocolVersion: string | null
  /** Stored credentials: none, a clear-text password, or one NuGet encrypted. */
  credentials: 'none' | 'clear' | 'encrypted'
  username: string | null
  /**
   * Why credentials stored for this name are not used: another config re-points the name to a
   * different URL than the one the credentials were saved for, or the URL is not https://.
   */
  credentialNote: string | null
  /** A folder of .nupkg files rather than a feed URL. */
  local: boolean
}

/** A config new sources can be saved to; `exists: false` means it is created on first use. */
export type NugetConfigTarget = { file: string; configPath: string; exists: boolean }

export type NugetSources = {
  sources: NugetSource[]
  workspace: NugetConfigTarget | null
  user: NugetConfigTarget
  /** Saved passwords are stored in clear text (macOS and Linux: NuGet encrypts on Windows only). */
  clearTextPasswords: boolean
  readAt: number
  error: string | null
}

export type NugetState = {
  root: string | null
  packages: PackageRef[]
  listedAt: number | null
  outdatedAt: number | null
  vulnerableAt: number | null
  cpm: CentralPackages | null
  /** Package sources; null until read. */
  sources: NugetSources | null
  busy: string | null
  error: string | null
}

export type NugetSearchResult = {
  id: string
  version: string
  description: string
  authors: string
  totalDownloads: number
  verified: boolean
  projectUrl: string | null
  /** The package sources it was found in. */
  sources: string[]
}

// ------------------------------------------------------------------ 8. EF Core

export type EfMigration = { id: string; name: string; applied: boolean | null }
export type EfContext = { name: string; fullName: string }

export type EfState = {
  root: string | null
  /** `dotnet ef --version`; a null version with an error when the tool is missing. */
  tool: { version: string | null; error: string | null; checkedAt: number } | null
  contexts: EfContext[]
  migrations: EfMigration[]
  listedAt: number | null
  /** Set when the database could not be reached, so `applied` is unknown. */
  dbError: string | null
  error: string | null
  busy: string | null
}

// ------------------------------------------------------------------ 9. Environment and configuration

export type DevCertState = 'trusted' | 'untrusted' | 'missing' | 'unknown'

export type GlobalJsonInfo = {
  file: string
  relPath: string
  sdkVersion: string | null
  rollForward: string | null
  allowPrerelease: boolean | null
}

export type EnvInfo = {
  root: string | null
  /** The SDK `dotnet --version` picks in the workspace (global.json applied). */
  activeSdk: string | null
  /** Why `dotnet --version` failed there, such as a pinned SDK that is not installed. */
  activeSdkError: string | null
  sdks: { version: string; path: string }[]
  runtimes: { name: string; version: string; path: string }[]
  globalJson: GlobalJsonInfo | null
  devCert: { state: DevCertState; detail: string }
  checkedAt: number
}

export type SecretsInfo = {
  userSecretsId: string | null
  file: string | null
  /** Flattened with ':' as `dotnet user-secrets list` shows them. */
  values: Record<string, string>
}

// ------------------------------------------------------------------ 10. Scaffolding

export type TemplateInfo = {
  /** As `dotnet new list` prints it; long names come truncated ("..."). */
  name: string
  shortNames: string[]
  languages: string[]
  defaultLanguage: string | null
  /** project, item or solution. */
  type: string
  author: string
  tags: string[]
}

export type TemplateOption = {
  /** The long option without dashes (`framework`). */
  name: string
  alias: string | null
  /** choice, bool, string, text, integer, float, hex… */
  type: string
  description: string
  choices: { value: string; description: string }[]
  default: string | null
}

export type TemplateDetails = { shortName: string; title: string; description: string; options: TemplateOption[] }

export type ScaffoldResult = {
  /** The folder dotnet new wrote into. */
  output: string
  /** Project files it created. */
  projects: string[]
  /** Other files it created. */
  files: string[]
  /** What was done after creating it: added to a solution, referenced. */
  steps: string[]
}

// ------------------------------------------------------------------ 11. Containers and Aspire

export type ContainerInfo = {
  id: string
  name: string
  image: string
  /** running, exited, created, paused, restarting, dead. */
  state: string
  status: string
  ports: string
  createdAt: string
  composeProject: string | null
  composeService: string | null
  composeFiles: string[]
}

export type DockerfileInfo = {
  file: string
  relPath: string
  /** The project in the same folder, if any. */
  projectId: string | null
  /** The build context its COPY lines expect (the solution folder for Visual Studio's Dockerfiles). */
  context: string
  contextRel: string
  tag: string
}

export type ComposeFileInfo = { file: string; relPath: string; project: string; services: string[] }

export type AspireResourceKind = 'project' | 'container' | 'executable' | 'database' | 'parameter' | 'connectionString' | 'other'

export type AspireResource = {
  name: string
  /** The Add* method: Project, Redis, Postgres, Database… */
  type: string
  kind: AspireResourceKind
  /** `AddProject<Projects.Demo_Api>` names Demo.Api. */
  projectName: string | null
  /** The resource it was added to (a database's server). */
  parent: string | null
  references: string[]
  line: number
}

export type AspireHost = {
  projectId: string
  name: string
  /** The file the resources were read from (AppHost.cs or Program.cs). */
  file: string | null
  resources: AspireResource[]
}

export type ContainersState = {
  root: string | null
  docker: { version: string | null; error: string | null } | null
  containers: ContainerInfo[]
  dockerfiles: DockerfileInfo[]
  composeFiles: ComposeFileInfo[]
  aspire: AspireHost[]
  checkedAt: number | null
  busy: string | null
  error: string | null
}

export type ComposeAction = 'up' | 'down' | 'restart' | 'pull' | 'build'
export type ContainerAction = 'start' | 'stop' | 'restart' | 'remove'

// ------------------------------------------------------------------ 12. Diagnostics

export type DiagTool = 'dotnet-counters' | 'dotnet-trace' | 'dotnet-dump' | 'dotnet-gcdump'

export type DiagTarget = {
  pid: number
  name: string
  /** The Orca Dot Net run it belongs to. */
  projectId: string | null
  commandLine: string
}

export type CounterSeries = { key: string; label: string; unit: string }
export type CounterSample = { at: number; stamp: string; values: Record<string, number> }

export type CounterSession = {
  pid: number
  name: string
  projectId: string | null
  startedAt: number
  status: 'starting' | 'running' | 'stopped' | 'error'
  error: string | null
  samples: CounterSample[]
}

export type DiagArtifact = {
  file: string
  name: string
  kind: 'trace' | 'speedscope' | 'chromium' | 'dump' | 'gcdump'
  size: number
  at: number
}

export type DiagState = {
  root: string | null
  /** Installed version of each tool, or null when missing; null until checked. */
  tools: Record<DiagTool, string | null> | null
  traceProfiles: { name: string; description: string }[]
  counters: CounterSession | null
  /** Where traces and dumps are written: `<workspace>/.orcanet/diagnostics`. */
  folder: string | null
  artifacts: DiagArtifact[]
  busy: string | null
  error: string | null
}

// ------------------------------------------------------------------ 13. Orca integration

export type WorktreeInfo = {
  workspaceId: string
  name: string
  branch: string | null
  path: string
  slot: number
  offset: number
  current: boolean
  main: boolean
}

export type WorktreesState = {
  /** The repository (Orca project) the focused workspace belongs to. */
  repository: string | null
  worktrees: WorktreeInfo[]
  step: number
  enabled: boolean
}

export type AgentAction = 'status' | 'build' | 'test' | 'build-test' | 'start' | 'stop' | 'restart' | 'logs'

/** What an agent reads from `.orcanet/status.json` or gets back from a request. */
export type AgentReport = {
  generatedAt: string
  workspace: { root: string; name: string; branch: string | null; portOffset: number } | null
  runs: {
    project: string
    status: RunStatus
    pid: number | null
    urls: string[]
    exitCode: number | null
    lastError: string | null
    /** The last lines of a crashed or exited run. */
    log?: string[]
  }[]
  build: {
    target: string
    action: BuildAction
    status: BuildRecord['status']
    durationMs: number | null
    errors: number
    warnings: number
    diagnostics: { severity: string; code: string; message: string; file: string | null; line: number | null; column: number | null }[]
  } | null
  tests: {
    status: TestRunRecord['status']
    passed: number
    failed: number
    skipped: number
    durationMs: number | null
    failures: { name: string; message: string | null; stackTrace: string | null; file: string | null; line: number | null }[]
  } | null
  /** Set on the answer to a request. */
  request?: { action: AgentAction; ok: boolean; message: string }
  /** The answer to a `logs` request. */
  log?: string[]
}

// ------------------------------------------------------------------ 15. MAUI: platforms, devices, wireless ADB

/** Output of adb, emulator and simulator commands. */
export const MAUI_SOURCE = 'maui'
/** Log source of a device's `adb logcat`. */
export const logcatSource = (serial: string): string => `logcat:${serial}`

export type MauiPlatform = 'android' | 'ios' | 'maccatalyst' | 'windows' | 'tizen'

export type AdbDevice = {
  serial: string
  /** device, offline, unauthorized, no permissions, recovery, sideload, bootloader… */
  state: string
  model: string | null
  product: string | null
  device: string | null
  transportId: string | null
  /** How adb reaches it: a cable, the network (Wi-Fi debugging), or a local emulator. */
  kind: 'usb' | 'wifi' | 'emulator'
  manufacturer: string | null
  androidVersion: string | null
  apiLevel: number | null
  /** The AVD an emulator runs. */
  avd: string | null
}

/** A service `adb mdns services` sees: a device offering pairing, or one ready to connect. */
export type MdnsService = { name: string; type: 'connect' | 'pairing' | 'legacy' | 'other'; address: string }

export type AppleDevice = { udid: string; name: string; runtime: string; state: string; kind: 'simulator' | 'device' }

/** "Pair device with QR code": the code shown, and how far pairing got. */
export type QrPairing = {
  name: string
  password: string
  /** What the QR code holds. */
  text: string
  startedAt: number
  status: 'waiting' | 'pairing' | 'connecting' | 'done' | 'failed' | 'expired'
  message: string | null
}

export type MauiState = {
  /** The worker's platform: Apple targets need darwin, Windows targets win32. */
  os: string
  /** The Android SDK in use and where it was found (setting, ANDROID_HOME, Visual Studio's…). */
  sdk: { path: string | null; source: string | null }
  adb: { path: string | null; version: string | null; error: string | null } | null
  /** The emulator program, when the SDK has one. */
  emulator: string | null
  devices: AdbDevice[]
  avds: string[]
  /** Wireless debugging services on the network; null until looked for. */
  mdns: { available: boolean; services: MdnsService[]; error: string | null } | null
  /** iOS simulators (macOS only). */
  apple: AppleDevice[]
  qr: QrPairing | null
  /** Devices whose `adb logcat` streams into the Output window. */
  logcats: string[]
  checkedAt: number | null
  busy: string | null
  error: string | null
  /** The result of the last action (paired, connected, switched to Wi-Fi…). */
  message: { ok: boolean; text: string } | null
}

// ------------------------------------------------------------------ 14. Publish

/** Output of `dotnet publish`, uploads and deployments. */
export const PUBLISH_SOURCE = 'publish'

/**
 * Where a profile publishes, as Visual Studio's Publish dialog names the targets:
 * - folder: a local or network folder.
 * - ftp: an FTP or FTPS server.
 * - webdeploy: a web server (IIS) or Azure through Web Deploy.
 * - package: a Web Deploy package (zip).
 * - container: a container registry or the local Docker.
 * - azure-webapp, azure-functions: Azure App Service and Azure Functions (zip deploy).
 * - azure-containerapp: Azure Container Apps.
 * - other: a method Orca Dot Net does not know, handed to `dotnet publish` as it is.
 */
export type PublishTarget =
  | 'folder'
  | 'ftp'
  | 'webdeploy'
  | 'package'
  | 'container'
  | 'azure-webapp'
  | 'azure-functions'
  | 'azure-containerapp'
  | 'other'

/** A `.pubxml` in a project's `Properties/PublishProfiles` folder. */
export type PublishProfile = {
  /** Absolute path of the .pubxml; the id. */
  file: string
  /** The file name without `.pubxml`. */
  name: string
  projectId: string
  target: PublishTarget
  /** The MSBuild properties of its PropertyGroups, as written. */
  properties: Record<string, string>
  /** A password is kept for it in Orca's encrypted secrets (never in the profile). */
  hasPassword: boolean
}

export type PublishStatus = 'running' | 'succeeded' | 'failed' | 'cancelled'

export type PublishRecord = {
  id: string
  /** The profile's file. */
  file: string
  profileName: string
  projectId: string
  projectName: string
  target: PublishTarget
  startedAt: number
  durationMs: number | null
  status: PublishStatus
  /** What it is doing now: publishing, uploading files, deploying. */
  step: string | null
  /** The folder, package, image or server it published to. */
  location: string | null
  /** The site to open once it is published. */
  siteUrl: string | null
  error: string | null
  errors: number
  warnings: number
}

/** Versions of the tools some targets need; null when missing. */
export type PublishTools = { az: string | null; docker: string | null; curl: string | null; msdeploy: string | null; checkedAt: number }

export type PublishState = {
  root: string | null
  profiles: PublishProfile[]
  listedAt: number | null
  active: PublishRecord | null
  /** Newest first, every workspace. */
  history: PublishRecord[]
  tools: PublishTools | null
  error: string | null
}

/** An Azure resource the Azure CLI lists for the target pickers. */
export type AzureResource = {
  name: string
  resourceGroup: string
  /** The full resource id; profiles keep it as `ResourceId`. */
  id: string
  /** The site or registry host name. */
  host: string | null
  /** `app`, `app,linux`, `functionapp,linux`… */
  kind: string
}

export type AzureResourceKind = 'webapp' | 'functionapp' | 'containerapp' | 'acr'

declare module 'orca' {
  interface PluginRequests {
    // 10. Scaffolding
    'scaffold.templates': { input: { force?: boolean }; output: { templates: TemplateInfo[]; error: string | null } }
    'scaffold.template': { input: { shortName: string; language?: string | null }; output: TemplateDetails }
    /** `outputDir` is relative to the workspace root. */
    'scaffold.create': {
      input: {
        shortName: string
        name: string
        outputDir: string
        language?: string | null
        options?: Record<string, string | boolean>
        solutionId?: string | null
        solutionFolder?: string | null
        referencedBy?: string[]
      }
      output: ScaffoldResult
    }
    'scaffold.solutionAdd': { input: { solutionId: string; projectId: string; folder?: string | null }; output: { ok: boolean } }
    'scaffold.solutionRemove': { input: { solutionId: string; projectId: string }; output: { ok: boolean } }
    'scaffold.referenceAdd': { input: { projectId: string; referenceIds: string[] }; output: { project: ProjectInfo } }
    'scaffold.referenceRemove': { input: { projectId: string; referenceId: string }; output: { project: ProjectInfo } }

    // 11. Containers and Aspire
    'containers.get': { input: { force?: boolean }; output: ContainersState }
    'docker.build': { input: { dockerfile: string; tag: string; context?: string | null }; output: ContainersState }
    /** `dotnet publish /t:PublishContainer`: an image without a Dockerfile (SDK container support). */
    'docker.publish': { input: { projectId: string; tag?: string | null }; output: ContainersState }
    'docker.compose': { input: { file: string; action: ComposeAction }; output: ContainersState }
    'docker.container': { input: { id: string; action: ContainerAction }; output: ContainersState }
    /** Loads `docker logs` into the Output window's `container:<name>` source. */
    'docker.logs': { input: { id: string; name: string; tail?: number }; output: { source: string } }

    // 12. Diagnostics
    'diag.get': { input: Record<string, never>; output: DiagState }
    'diag.checkTools': { input: Record<string, never>; output: DiagState }
    'diag.installTool': { input: { tool: DiagTool }; output: DiagState }
    'diag.targets': { input: Record<string, never>; output: { targets: DiagTarget[] } }
    'diag.countersStart': { input: { pid: number }; output: DiagState }
    'diag.countersStop': { input: Record<string, never>; output: DiagState }
    'diag.trace': { input: { pid: number; seconds: number; profile?: string | null; format?: 'NetTrace' | 'Speedscope' | 'Chromium' }; output: DiagState }
    'diag.dump': { input: { pid: number; type: 'Mini' | 'Heap' | 'Triage' | 'Full' }; output: DiagState }
    'diag.gcdump': { input: { pid: number }; output: DiagState }
    /** A trace or dump as base64, for the panel's save dialog. */
    'diag.read': { input: { file: string }; output: { name: string; base64: string; size: number } }
    'diag.delete': { input: { file: string }; output: DiagState }

    // 13. Orca integration
    'worktrees.get': { input: Record<string, never>; output: WorktreesState }
    /** Runs a project (by its path relative to the repository) in another worktree. */
    'worktrees.start': { input: { workspaceId: string; relPath: string }; output: RunInfo }
    'worktrees.stop': { input: { workspaceId: string; relPath: string }; output: { ok: boolean } }
    /** What `.orcanet/status.json` holds for the focused workspace. */
    'agent.report': { input: Record<string, never>; output: AgentReport }
    /** Runs an agent action (build, test, build-test, …) and answers once it is done. */
    'agent.run': { input: { action: AgentAction; project?: string | null; filter?: string | null }; output: AgentReport }
    /** Types a summary of the current failures (build, tests, crashed runs) into the agent. */
    'agent.sendReport': { input: Record<string, never>; output: SendResult }
    /** The agent bridge of the focused worktree: whether the setting allows it and whether it is on here; `enable` switches it. */
    'agent.bridge': { input: { enable?: boolean }; output: { allowed: boolean; enabled: boolean } }

    // 14. Publish
    'publish.get': { input: { force?: boolean }; output: PublishState }
    /** Creates a profile (no `file`) or rewrites one; a property set to '' is removed from the file. */
    'publish.save': {
      input: { file?: string; projectId: string; name: string; properties: Record<string, string>; password?: string; savePassword?: boolean }
      output: { profile: PublishProfile; state: PublishState }
    }
    'publish.rename': { input: { file: string; name: string }; output: { profile: PublishProfile; state: PublishState } }
    'publish.duplicate': { input: { file: string }; output: { profile: PublishProfile; state: PublishState } }
    'publish.delete': { input: { file: string }; output: PublishState }
    /** Stores (or with null forgets) the profile's password in Orca's encrypted secrets. */
    'publish.setPassword': { input: { file: string; password: string | null }; output: PublishState }
    /** Starts a publish; it answers at once and posts `dotnet.publish` as it goes. */
    'publish.run': { input: { file: string; password?: string }; output: PublishRecord }
    'publish.cancel': { input: Record<string, never>; output: { ok: boolean } }
    'publish.tools': { input: Record<string, never>; output: PublishState }
    'publish.azure': { input: { kind: AzureResourceKind }; output: { resources: AzureResource[]; error: string | null } }
    /** Creates profiles from an Azure `.publishsettings` file (its text, or its path). */
    'publish.import': { input: { projectId: string; content?: string; path?: string }; output: { profiles: PublishProfile[]; state: PublishState } }
    /** Opens a folder in the system file manager. */
    'publish.openFolder': { input: { path: string }; output: { opened: boolean } }
    /** Opens the local folder a profile publishes into (the folder, package or staging folder); answers its path. */
    'publish.openTarget': { input: { file: string }; output: { opened: boolean; path: string } }
    /** Writes a GitHub Actions workflow that publishes like the profile; answers its path. */
    'publish.workflow': { input: { file: string }; output: { file: string } }

    // 15. MAUI, devices and wireless ADB
    /** The Android SDK, adb, devices, emulators and simulators (looked up again with `force`). */
    'maui.get': { input: { force?: boolean }; output: MauiState }
    /** Lists the devices and wireless services again. */
    'maui.devices': { input: Record<string, never>; output: MauiState }
    /** Boots an Android emulator (`cold`: without its snapshot). */
    'maui.emulator': { input: { avd: string; cold?: boolean }; output: MauiState }
    /** `adb pair host:port code` (Android 11+ "Pair device with pairing code"). */
    'adb.pair': { input: { endpoint: string; code: string }; output: MauiState }
    'adb.connect': { input: { endpoint: string }; output: MauiState }
    'adb.disconnect': { input: { serial: string }; output: MauiState }
    /** Switches a USB device to Wi-Fi debugging (`adb tcpip`), then connects to it over the network. */
    'adb.tcpip': { input: { serial: string; port?: number }; output: MauiState }
    /** Starts "Pair device with QR code": answers the code to show, then pairs once the phone scans it. */
    'adb.qrStart': { input: Record<string, never>; output: MauiState }
    'adb.qrCancel': { input: Record<string, never>; output: MauiState }
    /** `adb kill-server`, then lists the devices again. */
    'adb.restart': { input: Record<string, never>; output: MauiState }
    /** Opens `adb -s <serial> shell` in an Orca terminal. */
    'adb.shell': { input: { serial: string }; output: { terminalId: string } }
    /** Streams (or with `stop`, stops) a device's logcat into the Output window's `logcat:<serial>`. */
    'adb.logcat': { input: { serial: string; stop?: boolean }; output: MauiState }
    /** A device screenshot (PNG) as base64, for the save dialog. */
    'adb.screenshot': { input: { serial: string }; output: { name: string; base64: string } }

    /** Rescans the focused workspace (cached for a few seconds unless `force`). */
    'ctx.refresh': { input: { force?: boolean }; output: Snapshot }
    'run.start': {
      input: { projectId: string; profile?: string | null; watch?: boolean }
      output: RunInfo
    }
    'run.stop': { input: { projectId: string }; output: { ok: boolean } }
    'run.restart': { input: { projectId: string }; output: RunInfo }
    /** Runs the project in its own Orca terminal instead of the panel's log view. */
    'run.terminal': {
      input: { projectId: string; profile?: string | null; watch?: boolean }
      output: { terminalId: string }
    }
    'run.stopAll': { input: { rootOnly?: boolean }; output: { stopped: number } }
    /** Forgets runs that have ended (stopped, exited, crashed). */
    'run.clearEnded': { input: Record<string, never>; output: { removed: number } }
    'startup.start': { input: Record<string, never>; output: { started: number } }
    'group.save': { input: { name: string; projects: string[] }; output: Prefs }
    'group.delete': { input: { name: string }; output: Prefs }
    'group.start': { input: { name: string }; output: { started: number } }
    'group.stop': { input: { name: string }; output: { stopped: number } }
    'prefs.set': { input: Partial<Prefs>; output: Prefs }
    'prefs.toggle': {
      input: { list: 'favorites' | 'startup'; relPath: string }
      output: Prefs
    }
    'build.run': { input: { target: string; action: BuildAction }; output: BuildRecord }
    'build.cancel': { input: Record<string, never>; output: { ok: boolean } }
    'logs.get': { input: { source: string; limit?: number }; output: { lines: LogLine[] } }
    'logs.clear': { input: { source: string }; output: { ok: boolean } }
    'logs.entry': { input: { source: string; seq: number }; output: { text: string } }
    'logs.pin': { input: { source: string; seq: number }; output: { pins: PinnedEntry[] } }
    'logs.unpin': { input: { source: string; seq: number }; output: { pins: PinnedEntry[] } }
    'logs.sendToAgent': {
      input: { source: string; seq: number }
      output: SendResult
    }
    'diag.sendToAgent': { input: Record<string, never>; output: SendResult }
    'file.open': { input: { file: string; line?: number | null }; output: { opened: boolean } }
    /** A folder of the workspace for the Solution Explorer: folders first, build output left out. */
    'files.list': { input: { dir: string }; output: { entries: FileEntry[]; truncated: boolean } }
    /** Shows a file (selected) or a folder (opened) in Explorer, Finder or the desktop's file manager. */
    'files.reveal': { input: { path: string }; output: { opened: boolean } }
    'proc.list': { input: Record<string, never>; output: { processes: OsProcess[] } }
    'proc.kill': { input: { pid: number }; output: { ok: boolean; message: string } }
    'port.free': { input: { port: number }; output: { pids: number[]; message: string } }
    /** Every running .NET process on the machine with its listening ports, matched to projects. */
    'apps.list': { input: Record<string, never>; output: { apps: DotnetApp[] } }
    /**
     * Stops every running instance of the given projects (default: every project of the focused
     * workspace): runs Orca Dot Net started, and copies started elsewhere (a terminal, an IDE, a
     * stuck process), with the `dotnet run` / `dotnet watch` above them.
     */
    'apps.stopInstances': { input: { projectIds?: string[] }; output: { stopped: number; message: string } }

    // 5. URLs and endpoints
    /** Candidate links of a running project (Swagger, Scalar, OpenAPI, health, dashboard), probed. */
    'endpoints.probe': { input: { projectId: string }; output: { links: ProbeLink[] } }
    'http.files': { input: Record<string, never>; output: { files: HttpFile[] } }
    'http.send': { input: { file: string; index: number; env?: string | null }; output: HttpResponse }

    // 6. Testing
    'tests.get': { input: Record<string, never>; output: TestState }
    'tests.discover': { input: { projectIds?: string[] }; output: TestState }
    /** Neither projects nor keys: every test project. `keys` picks tests; `failedOnly` reruns failures. */
    'tests.run': {
      input: { projectIds?: string[]; keys?: string[]; failedOnly?: boolean; coverage?: boolean }
      output: TestRunRecord
    }
    'tests.cancel': { input: Record<string, never>; output: { ok: boolean } }
    /** Sends the failures (all, or `keys`) to the workspace's agent. */
    'tests.sendToAgent': { input: { keys?: string[] }; output: SendResult }

    // 7. NuGet
    'nuget.get': { input: Record<string, never>; output: NugetState }
    'nuget.refresh': { input: { outdated?: boolean; vulnerable?: boolean }; output: NugetState }
    /** Searches one package source by name, or every enabled one; `errors` names the sources that failed. */
    'nuget.search': { input: { query: string; prerelease?: boolean; source?: string }; output: { results: NugetSearchResult[]; errors: string[] } }
    /** Versions across the enabled package sources. */
    'nuget.versions': { input: { id: string; prerelease?: boolean }; output: { versions: string[]; errors: string[] } }
    /** Reads the package sources again from the NuGet.Config files. */
    'nuget.sources': { input: Record<string, never>; output: NugetState }
    /** Adds a source to the workspace's or the user's NuGet.Config, or updates the one of that name there. */
    'nuget.saveSource': {
      /**
       * The password never goes on a command line. Where NuGet cannot encrypt it (macOS, Linux) it is
       * written in clear text, which a workspace nuget.config (often committed) only gets with
       * `allowClearTextInWorkspace`.
       */
      input: { name: string; url: string; target: 'workspace' | 'user'; username?: string; password?: string; allowClearTextInWorkspace?: boolean }
      output: NugetState
    }
    'nuget.removeSource': { input: { name: string }; output: NugetState }
    'nuget.enableSource': { input: { name: string; enabled: boolean }; output: NugetState }
    /** Adds or updates a package in each project (in Directory.Packages.props under CPM). */
    'nuget.install': { input: { projectIds: string[]; id: string; version: string }; output: NugetState }
    'nuget.remove': { input: { projectIds: string[]; id: string }; output: NugetState }

    // 8. EF Core
    'ef.get': { input: Record<string, never>; output: EfState }
    'ef.checkTool': { input: Record<string, never>; output: EfState }
    'ef.installTool': { input: { update?: boolean }; output: EfState }
    /** Lists the DbContexts and migrations of the selected projects. */
    'ef.refresh': { input: Record<string, never>; output: EfState }
    'ef.add': { input: { name: string; outputDir?: string }; output: EfState }
    /** `target`: a migration id or name, or '0' to revert them all; omitted: the latest. */
    'ef.update': { input: { target?: string }; output: EfState }
    'ef.remove': { input: { force?: boolean }; output: EfState }
    'ef.script': { input: { from?: string; to?: string; idempotent?: boolean }; output: { sql: string } }

    // 9. Environment and configuration
    'env.info': { input: { force?: boolean }; output: EnvInfo }
    /** Writes the sdk section of global.json at the workspace root; a null version removes it. */
    'env.pinSdk': { input: { version: string | null; rollForward?: string }; output: EnvInfo }
    'env.trustCert': { input: Record<string, never>; output: { ok: boolean; message: string } }
    'launch.setEnv': {
      input: { projectId: string; profile: string; variables: Record<string, string> }
      output: { project: ProjectInfo }
    }
    'secrets.get': { input: { projectId: string }; output: SecretsInfo }
    'secrets.init': { input: { projectId: string }; output: SecretsInfo }
    'secrets.set': { input: { projectId: string; key: string; value: string }; output: SecretsInfo }
    'secrets.remove': { input: { projectId: string; key: string }; output: SecretsInfo }
  }
  interface PluginPanelEvents {
    /** Runs, builds and diagnostics changed. */
    'dotnet.state': DotnetState
    /** New log lines, batched per flush. */
    'dotnet.logs': { batches: { source: string; lines: LogLine[] }[] }
    'dotnet.pins': { pins: PinnedEntry[] }
    'dotnet.tests': TestState
    'dotnet.nuget': NugetState
    'dotnet.ef': EfState
    'dotnet.containers': ContainersState
    'dotnet.diag': DiagState
    'dotnet.publish': PublishState
    'dotnet.maui': MauiState
  }
}
