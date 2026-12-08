// A sample snapshot for panel tests and `orca plugin check` scenarios. Orca never loads it.
import type { LogLine, Snapshot } from './protocol'

const root = 'C:\\src\\Demo'
const api = `${root}\\src\\Demo.Api\\Demo.Api.csproj`
const cli = `${root}\\src\\Demo.Cli\\Demo.Cli.csproj`
const core = `${root}\\src\\Demo.Core\\Demo.Core.csproj`
const tests = `${root}\\tests\\Demo.Tests\\Demo.Tests.csproj`

export const ids = { root, api, cli, core, tests, sln: `${root}\\Demo.slnx` }

export function sampleSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    discovery: {
      root,
      workspaceId: 'ws-1',
      workspaceName: 'Demo',
      solutions: [
        {
          id: ids.sln,
          name: 'Demo.slnx',
          relPath: 'Demo.slnx',
          projectIds: [api, cli, core, tests],
          folders: { [api]: 'src', [cli]: 'src', [core]: 'src', [tests]: 'tests' },
          items: [{ file: `${root}\\README.md`, folder: 'Solution Items' }]
        }
      ],
      projects: [
        {
          id: api,
          name: 'Demo.Api',
          relPath: 'src/Demo.Api/Demo.Api.csproj',
          language: 'csharp',
          kind: 'web',
          sdk: 'Microsoft.NET.Sdk.Web',
          targetFrameworks: ['net10.0'],
          outputType: 'Exe',
          launchProfiles: [
            { name: 'http', commandName: 'Project', applicationUrl: 'http://localhost:5096', environment: 'Development', environmentVariables: { ASPNETCORE_ENVIRONMENT: 'Development' }, runnable: true },
            { name: 'https', commandName: 'Project', applicationUrl: 'https://localhost:7103;http://localhost:5096', environment: 'Development', environmentVariables: { ASPNETCORE_ENVIRONMENT: 'Development' }, runnable: true }
          ],
          runnable: true,
          packages: ['Microsoft.AspNetCore.OpenApi', 'Swashbuckle.AspNetCore'],
          userSecretsId: 'demo-api-secrets',
          projectReferences: []
        },
        {
          id: cli,
          name: 'Demo.Cli',
          relPath: 'src/Demo.Cli/Demo.Cli.csproj',
          language: 'csharp',
          kind: 'console',
          sdk: 'Microsoft.NET.Sdk',
          targetFrameworks: ['net10.0'],
          outputType: 'Exe',
          launchProfiles: [],
          runnable: true,
          packages: [],
          userSecretsId: null,
          projectReferences: []
        },
        {
          id: core,
          name: 'Demo.Core',
          relPath: 'src/Demo.Core/Demo.Core.csproj',
          language: 'csharp',
          kind: 'library',
          sdk: 'Microsoft.NET.Sdk',
          targetFrameworks: ['net10.0'],
          outputType: 'Library',
          launchProfiles: [],
          runnable: false,
          packages: ['Microsoft.EntityFrameworkCore.Sqlite', 'Microsoft.EntityFrameworkCore.Design'],
          userSecretsId: null,
          projectReferences: []
        },
        {
          id: tests,
          name: 'Demo.Tests',
          relPath: 'tests/Demo.Tests/Demo.Tests.csproj',
          language: 'csharp',
          kind: 'test',
          sdk: 'Microsoft.NET.Sdk',
          targetFrameworks: ['net10.0'],
          outputType: 'Library',
          launchProfiles: [],
          runnable: false,
          packages: ['coverlet.collector', 'Microsoft.NET.Test.Sdk', 'xunit', 'xunit.runner.visualstudio'],
          userSecretsId: null,
          projectReferences: []
        }
      ],
      looseProjectIds: [],
      workflows: [{ file: `${root}\\.github\\workflows\\ci.yml`, relPath: '.github/workflows/ci.yml', name: 'CI' }],
      scannedAt: 0,
      warnings: []
    },
    problem: null,
    prefs: {
      configuration: 'Debug',
      runtime: '',
      favorites: [],
      startup: ['src/Demo.Api/Demo.Api.csproj'],
      groups: [{ name: 'Backend', projects: ['src/Demo.Api/Demo.Api.csproj', 'src/Demo.Cli/Demo.Cli.csproj'] }],
      profileByProject: {},
      watchByProject: {},
      efProject: '',
      efStartup: '',
      efContext: '',
      httpEnv: '',
      coverage: true,
      worktreePorts: true,
      portStep: 10,
      mauiFramework: {},
      androidDevice: '',
      appleDevice: '',
      mauiUnpackaged: true,
      mauiLogcat: true,
      adbRecent: []
    },
    pins: [],
    ports: { slot: 0, offset: 0, worktree: 'Demo' },
    runs: [],
    builds: [],
    diagnostics: [],
    diagnosticsFrom: null,
    job: null,
    ...overrides
  }
}

export const runningApi = (now: number) => ({
  projectId: api,
  projectName: 'Demo.Api',
  root,
  status: 'running' as const,
  pid: 4242,
  startedAt: now - 60000,
  readyAt: now - 55000,
  endedAt: null,
  exitCode: null,
  profile: 'http',
  watch: false,
  configuration: 'Debug',
  runtime: '',
  urls: ['http://localhost:5096'],
  lastError: null,
  command: 'dotnet run --project ... --launch-profile http',
  dashboardUrl: null,
  portOffset: 0,
  worktree: 'Demo'
})

export const failedBuild = (now: number): Partial<Snapshot> => ({
  builds: [
    {
      id: 'b1',
      root,
      target: ids.sln,
      targetName: 'Demo.slnx',
      action: 'build',
      configuration: 'Debug',
      startedAt: now - 30000,
      durationMs: 4200,
      status: 'failed',
      errors: 1,
      warnings: 1,
      command: 'dotnet build Demo.slnx -c Debug'
    }
  ],
  diagnostics: [
    {
      severity: 'error',
      code: 'CS0103',
      message: "The name 'foo' does not exist in the current context",
      file: `${root}\\src\\Demo.Api\\Program.cs`,
      line: 12,
      column: 5,
      project: api
    },
    {
      severity: 'warning',
      code: 'CS8618',
      message: "Non-nullable property 'Name' must contain a non-null value when exiting constructor.",
      file: `${root}\\src\\Demo.Core\\Class1.cs`,
      line: 3,
      column: 19,
      project: core
    }
  ],
  diagnosticsFrom: 'b1'
})

export function apiLogs(now: number): LogLine[] {
  const lines: Omit<LogLine, 'seq' | 'at'>[] = [
    { stream: 'sys', level: 'debug', text: '── dotnet run --project Demo.Api.csproj --launch-profile http' },
    { stream: 'out', level: 'info', text: 'Microsoft.Hosting.Lifetime[14]', category: 'Microsoft.Hosting.Lifetime' },
    { stream: 'out', level: 'info', text: '      Now listening on: http://localhost:5096', cont: true },
    { stream: 'out', level: 'warn', text: 'Microsoft.AspNetCore.HttpsPolicy.HttpsRedirectionMiddleware[3]', category: 'Microsoft.AspNetCore.HttpsPolicy.HttpsRedirectionMiddleware' },
    { stream: 'out', level: 'warn', text: '      Failed to determine the https port for redirect.', cont: true },
    { stream: 'out', level: 'error', text: 'Microsoft.AspNetCore.Server.Kestrel[13]', category: 'Microsoft.AspNetCore.Server.Kestrel' },
    { stream: 'out', level: 'error', text: '      System.InvalidOperationException: boom', cont: true },
    { stream: 'out', level: 'error', text: '         at Program.<Main>$(String[] args) in C:\\src\\Demo\\src\\Demo.Api\\Program.cs:line 22', cont: true }
  ]
  return lines.map((l, i) => ({ ...l, seq: i + 1, at: now - (lines.length - i) * 1000 }))
}
