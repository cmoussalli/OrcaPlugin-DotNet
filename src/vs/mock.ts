// A stand-in for Orca's frame API with sample data, used only when the panel is opened in a
// plain browser (design previews). Orca always provides the real `orca` global.
import { apiLogs, failedBuild, ids, runningApi, sampleSnapshot } from '../fixtures'
import type { AgentReport, ContainersState, DotnetApp, MauiState, ProjectInfo, DiagState, EfState, EnvInfo, HttpFile, LogLine, NugetState, PublishState, Snapshot, TestCase, TestState, WorktreesState } from '../protocol'

/** Sample answers for the Endpoints, Tests, NuGet, EF Core and Environment windows. */
function featureSamples(now: number): Record<string, (input: Record<string, unknown>) => unknown> {
  const t = (fullName: string, outcome: TestCase['outcome'], durationMs: number | null, message: string | null = null): TestCase => ({
    key: `${ids.tests}::${fullName}`,
    projectId: ids.tests,
    fullName,
    filterName: fullName.replace(/\(.*$/, ''),
    outcome,
    durationMs,
    message,
    stackTrace: message ? `   at Demo.Tests.CalculatorTests.Divide_Rounds() in ${ids.root}\\tests\\Demo.Tests\\CalculatorTests.cs:line 31` : null,
    stdout: null,
    location: message ? { file: `${ids.root}\\tests\\Demo.Tests\\CalculatorTests.cs`, line: 31 } : null
  })
  const tests: TestState = {
    root: ids.root,
    projects: [{ projectId: ids.tests, projectName: 'Demo.Tests', discoveredAt: now - 60000, error: null }],
    tests: [
      t('Demo.Tests.UnitTest1.Test1', 'passed', 3),
      t('Demo.Tests.CalculatorTests.Add_ReturnsTheSum(a: 1, b: 2, expected: 3)', 'passed', 1),
      t('Demo.Tests.CalculatorTests.Add_ReturnsTheSum(a: -1, b: 1, expected: 0)', 'passed', 1),
      t('Demo.Tests.CalculatorTests.Divide_Rounds', 'failed', 12, 'Assert.Equal() Failure: Values differ\nExpected: 3\nActual:   2'),
      t('Demo.Tests.CalculatorTests.Describe_IsPending', 'skipped', 0),
      t('Demo.Tests.Integration.ApiTests.GetForecast_ReturnsFive', 'notrun', null)
    ],
    discovering: false,
    run: null,
    history: [{ id: 't1', startedAt: now - 30000, durationMs: 4100, status: 'failed', scope: 'All tests', passed: 3, failed: 1, skipped: 1, total: 5, coverage: true, error: null }],
    coverage: {
      name: 'Total',
      at: now - 26000,
      lineRate: 0.72,
      branchRate: 0.5,
      linesCovered: 18,
      linesValid: 25,
      packages: [
        { name: 'Demo.Core', lineRate: 0.86, branchRate: 0.66, linesCovered: 12, linesValid: 14 },
        { name: 'Demo.Api', lineRate: 0.45, branchRate: 0.25, linesCovered: 6, linesValid: 11 }
      ]
    }
  }
  const pkg = (id: string, projectId: string, v: string, latest: string | null = null, vuln = false) => ({
    id,
    projectId,
    requested: v,
    resolved: v,
    latest,
    vulnerabilities: vuln ? [{ severity: 'High', advisoryUrl: 'https://github.com/advisories/GHSA-0000-0000-0000' }] : [],
    frameworks: ['net10.0'],
    central: false
  })
  const nuget: NugetState = {
    root: ids.root,
    packages: [
      pkg('Microsoft.AspNetCore.OpenApi', ids.api, '10.0.0'),
      pkg('Swashbuckle.AspNetCore', ids.api, '6.5.0', '7.2.0'),
      pkg('System.Text.Json', ids.core, '8.0.0', '10.0.1', true),
      pkg('Microsoft.EntityFrameworkCore.Sqlite', ids.core, '9.0.0', '10.0.1'),
      pkg('xunit', ids.tests, '2.9.3'),
      pkg('coverlet.collector', ids.tests, '6.0.4', '10.1.1'),
      pkg('Microsoft.NET.Test.Sdk', ids.tests, '17.14.1', '18.12.0')
    ],
    listedAt: now - 120000,
    outdatedAt: now - 110000,
    vulnerableAt: now - 100000,
    cpm: null,
    sources: {
      sources: [
        { name: 'nuget.org', url: 'https://api.nuget.org/v3/index.json', enabled: true, file: 'C:\\Users\\me\\AppData\\Roaming\\NuGet\\NuGet.Config', configPath: '~/AppData/Roaming/NuGet/NuGet.Config', scope: 'user', protocolVersion: '3', credentials: 'none', username: null, credentialNote: null, local: false },
        { name: 'Contoso', url: 'https://pkgs.dev.azure.com/contoso/_packaging/main/nuget/v3/index.json', enabled: true, file: `${ids.root}\\nuget.config`, configPath: 'nuget.config', scope: 'workspace', protocolVersion: null, credentials: 'encrypted', username: 'me', credentialNote: null, local: false },
        { name: 'Local', url: 'C:\\packages', enabled: false, file: `${ids.root}\\nuget.config`, configPath: 'nuget.config', scope: 'workspace', protocolVersion: null, credentials: 'none', username: null, credentialNote: null, local: true }
      ],
      workspace: { file: `${ids.root}\\nuget.config`, configPath: 'nuget.config', exists: true },
      user: { file: 'C:\\Users\\me\\AppData\\Roaming\\NuGet\\NuGet.Config', configPath: '~/AppData/Roaming/NuGet/NuGet.Config', exists: true },
      clearTextPasswords: false,
      readAt: now,
      error: null
    },
    busy: null,
    error: null
  }
  const ef: EfState = {
    root: ids.root,
    tool: { version: '10.0.1', error: null, checkedAt: now },
    contexts: [{ name: 'AppDbContext', fullName: 'Demo.Core.Data.AppDbContext' }],
    migrations: [
      { id: '20251101093000_Initial', name: 'Initial', applied: true },
      { id: '20251115141200_AddTodos', name: 'AddTodos', applied: true },
      { id: '20251203110500_AddTags', name: 'AddTags', applied: false }
    ],
    listedAt: now - 5000,
    dbError: null,
    error: null,
    busy: null
  }
  const env: EnvInfo = {
    root: ids.root,
    activeSdk: '10.0.404',
    activeSdkError: null,
    sdks: [
      { version: '9.0.308', path: 'C:\\Program Files\\dotnet\\sdk' },
      { version: '10.0.404', path: 'C:\\Program Files\\dotnet\\sdk' },
      { version: '11.0.100', path: 'C:\\Program Files\\dotnet\\sdk' }
    ],
    runtimes: [
      { name: 'Microsoft.NETCore.App', version: '9.0.11', path: '' },
      { name: 'Microsoft.NETCore.App', version: '10.0.15', path: '' },
      { name: 'Microsoft.AspNetCore.App', version: '10.0.15', path: '' }
    ],
    globalJson: { file: `${ids.root}\\global.json`, relPath: 'global.json', sdkVersion: '10.0.404', rollForward: 'latestFeature', allowPrerelease: null },
    devCert: { state: 'trusted', detail: 'A trusted certificate was found: 6676 - CN=localhost' },
    checkedAt: now
  }
  const httpFile: HttpFile = {
    file: `${ids.root}\\src\\Demo.Api\\Demo.Api.http`,
    relPath: 'src/Demo.Api/Demo.Api.http',
    projectId: ids.api,
    variables: { 'Demo.Api_HostAddress': 'http://localhost:5096' },
    requests: [
      { index: 0, name: null, method: 'GET', url: '{{Demo.Api_HostAddress}}/openapi/v1.json', line: 3, headers: [['Accept', 'application/json']], body: '' },
      { index: 1, name: null, method: 'GET', url: '{{Demo.Api_HostAddress}}/weatherforecast/', line: 8, headers: [['Accept', 'application/json']], body: '' },
      { index: 2, name: 'create', method: 'POST', url: '{{Demo.Api_HostAddress}}/todos', line: 13, headers: [['Content-Type', 'application/json']], body: '{ "title": "x" }' }
    ],
    environments: ['dev', 'staging']
  }
  return {
    'tests.get': () => tests,
    'tests.discover': () => tests,
    'nuget.get': () => nuget,
    'nuget.refresh': () => nuget,
    'nuget.versions': () => ({ versions: ['7.2.0', '7.1.0', '7.0.0', '6.9.0', '6.5.0'], errors: [] }),
    'nuget.sources': () => nuget,
    'nuget.search': () => ({
      results: [
        { id: 'Serilog', version: '4.2.0', description: 'Simple .NET logging with fully-structured events', authors: 'Serilog Contributors', totalDownloads: 1.6e9, verified: true, projectUrl: null, sources: ['nuget.org'] },
        { id: 'Serilog.AspNetCore', version: '9.0.0', description: 'Serilog support for ASP.NET Core logging', authors: 'Microsoft, Serilog Contributors', totalDownloads: 4.1e8, verified: true, projectUrl: null, sources: ['nuget.org', 'Contoso'] },
        { id: 'Contoso.Logging', version: '2.1.0', description: '', authors: '', totalDownloads: 0, verified: false, projectUrl: null, sources: ['Contoso'] }
      ],
      errors: []
    }),
    'ef.get': () => ef,
    'ef.checkTool': () => ef,
    'ef.refresh': () => ef,
    'env.info': () => env,
    'secrets.get': () => ({ userSecretsId: 'demo-api-secrets', file: 'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\UserSecrets\\demo-api-secrets\\secrets.json', values: { 'ConnectionStrings:Default': 'Data Source=demo.db', 'Stripe:ApiKey': 'sk_test_123' } }),
    'http.files': () => ({ files: [httpFile] }),
    'http.send': () => ({
      method: 'GET',
      url: 'http://localhost:5096/weatherforecast/',
      status: 200,
      statusText: 'OK',
      headers: [['Content-Type', 'application/json; charset=utf-8'], ['Date', new Date(now).toUTCString()]],
      body: '[{"date":"2026-12-07","temperatureC":21,"summary":"Mild","temperatureF":69},{"date":"2026-12-08","temperatureC":-3,"summary":"Bracing","temperatureF":27}]',
      truncated: false,
      size: 152,
      durationMs: 18,
      error: null,
      requestHeaders: [['Accept', 'application/json']],
      requestBody: ''
    }),
    'endpoints.probe': () => ({
      links: [
        { kind: 'app', label: 'App', url: 'http://localhost:5096', status: 404, ok: false },
        { kind: 'swagger', label: 'Swagger UI', url: 'http://localhost:5096/swagger', status: 301, ok: true },
        { kind: 'openapi', label: 'swagger.json', url: 'http://localhost:5096/swagger/v1/swagger.json', status: 200, ok: true },
        { kind: 'openapi', label: 'OpenAPI', url: 'http://localhost:5096/openapi/v1.json', status: 200, ok: true },
        { kind: 'health', label: 'Health', url: 'http://localhost:5096/health', status: 200, ok: true }
      ]
    })
  }
}


/** Sample answers for the Scaffold, Containers, Diagnostics and Worktrees windows (10–13). */
function devstackSamples(now: number): Record<string, (input: Record<string, unknown>) => unknown> {
  const tpl = (name: string, short: string, type: string, tags: string, langs = ['C#']) => ({ name, shortNames: [short], languages: langs, defaultLanguage: langs[0] ?? null, type, author: 'Microsoft', tags: tags.split('/') })
  const templates = [
    tpl('ASP.NET Core Web API', 'webapi', 'project', 'Web/WebAPI/API', ['C#', 'F#']),
    tpl('ASP.NET Core Empty', 'web', 'project', 'Web/Empty', ['C#', 'F#']),
    tpl('Blazor Web App', 'blazor', 'project', 'Web/Blazor'),
    tpl('Class Library', 'classlib', 'project', 'Common/Library', ['C#', 'F#', 'VB']),
    tpl('Console App', 'console', 'project', 'Common/Console', ['C#', 'F#', 'VB']),
    tpl('Worker Service', 'worker', 'project', 'Common/Worker/Web'),
    tpl('xUnit Test Project', 'xunit', 'project', 'Test/xUnit', ['C#', 'F#', 'VB']),
    tpl('.NET Aspire App Host', 'aspire-apphost', 'project', 'Common/.NET Aspire/Cloud'),
    tpl('API Controller', 'apicontroller', 'item', 'Web/ASP.NET'),
    tpl('Razor Component', 'razorcomponent', 'item', 'Web/ASP.NET'),
    tpl('EditorConfig file', 'editorconfig', 'item', 'Config'),
    tpl('Solution File', 'sln', 'solution', 'Solution', [])
  ]
  const details = {
    shortName: 'webapi',
    title: 'ASP.NET Core Web API (C#)',
    description: 'A project template for creating a RESTful Web API using ASP.NET Core controllers or minimal APIs.',
    options: [
      { name: 'framework', alias: '-f', type: 'choice', description: 'The target framework for the project.', choices: [{ value: 'net10.0', description: '' }, { value: 'net9.0', description: 'Target net9.0' }], default: 'net10.0' },
      { name: 'auth', alias: '-au', type: 'choice', description: 'The type of authentication to use', choices: [{ value: 'None', description: 'No authentication' }, { value: 'SingleOrg', description: 'Organizational' }], default: 'None' },
      { name: 'use-controllers', alias: '-controllers', type: 'bool', description: 'Whether to use controllers instead of minimal APIs.', choices: [], default: 'false' },
      { name: 'no-https', alias: null, type: 'bool', description: 'Whether to turn off HTTPS.', choices: [], default: 'false' }
    ]
  }
  const containers: ContainersState = {
    root: ids.root,
    docker: { version: '29.1.0', error: null },
    containers: [
      { id: 'a1b2c3d4e5f6', name: 'demo-db-1', image: 'postgres:17', state: 'running', status: 'Up 2 hours', ports: '0.0.0.0:5432->5432/tcp', createdAt: '', composeProject: 'demo', composeService: 'db', composeFiles: [`${ids.root}\\compose.yaml`] },
      { id: 'b2c3d4e5f6a1', name: 'cache-xk2p', image: 'redis:7.4', state: 'running', status: 'Up 5 minutes', ports: '127.0.0.1:6379->6379/tcp', createdAt: '', composeProject: null, composeService: null, composeFiles: [] },
      { id: 'c3d4e5f6a1b2', name: 'demo-api-old', image: 'demo.api:dev', state: 'exited', status: 'Exited (0) 3 days ago', ports: '', createdAt: '', composeProject: null, composeService: null, composeFiles: [] }
    ],
    dockerfiles: [{ file: `${ids.root}\\src\\Demo.Api\\Dockerfile`, relPath: 'src/Demo.Api/Dockerfile', projectId: ids.api, context: ids.root, contextRel: '.', tag: 'demo.api:dev' }],
    composeFiles: [{ file: `${ids.root}\\compose.yaml`, relPath: 'compose.yaml', project: 'demo', services: ['db', 'api'] }],
    aspire: [
      {
        projectId: ids.api,
        name: 'Demo.AppHost',
        file: `${ids.root}\\src\\Demo.AppHost\\AppHost.cs`,
        resources: [
          { name: 'cache', type: 'Redis', kind: 'container', projectName: null, parent: null, references: [], line: 3 },
          { name: 'pg', type: 'Postgres', kind: 'container', projectName: null, parent: null, references: [], line: 4 },
          { name: 'appdb', type: 'Database', kind: 'database', projectName: null, parent: 'pg', references: [], line: 5 },
          { name: 'api', type: 'Project', kind: 'project', projectName: 'Demo.Api', parent: null, references: ['cache', 'appdb'], line: 6 }
        ]
      }
    ],
    checkedAt: now,
    busy: null,
    error: null
  }
  const samples = Array.from({ length: 40 }, (_, i) => ({
    at: now - (40 - i) * 1000,
    stamp: String(i),
    values: {
      cpu: 4 + 3 * Math.sin(i / 3) + (i > 30 ? 18 : 0),
      workingSet: 82 + i * 0.6,
      gcHeap: 9 + 4 * Math.abs(Math.sin(i / 5)),
      allocRate: 1.5 + Math.abs(Math.cos(i / 4)) * 2,
      gcRate: i % 7 === 0 ? 1 : 0,
      threads: 6 + (i > 30 ? 3 : 0),
      exceptions: i === 33 ? 2 : 0,
      activeRequests: i > 30 ? 4 : 0,
      requestP95: 12 + (i > 30 ? 40 : 0)
    }
  }))
  const diag: DiagState = {
    root: ids.root,
    tools: { 'dotnet-counters': '10.0.750501', 'dotnet-trace': '10.0.750501', 'dotnet-dump': '10.0.750501', 'dotnet-gcdump': null },
    traceProfiles: [
      { name: 'dotnet-common', description: 'Lightweight .NET runtime diagnostics' },
      { name: 'dotnet-sampled-thread-time', description: 'Samples .NET thread stacks' },
      { name: 'gc-verbose', description: 'Tracks GC collections and samples object allocations' }
    ],
    counters: { pid: 30432, name: 'Demo.Api', projectId: ids.api, startedAt: now - 40000, status: 'running', error: null, samples },
    folder: `${ids.root}\\.orcanet\\diagnostics`,
    artifacts: [
      { file: `${ids.root}\\.orcanet\\diagnostics\\Demo.Api_20261206_210912.speedscope.json`, name: 'Demo.Api_20261206_210912.speedscope.json', kind: 'speedscope', size: 22385, at: now - 600000 },
      { file: `${ids.root}\\.orcanet\\diagnostics\\Demo.Api_20261206_210912.nettrace`, name: 'Demo.Api_20261206_210912.nettrace', kind: 'trace', size: 3451998, at: now - 600000 },
      { file: `${ids.root}\\.orcanet\\diagnostics\\Demo.Api_20261206_211044.dmp`, name: 'Demo.Api_20261206_211044.dmp', kind: 'dump', size: 5032502, at: now - 400000 }
    ],
    busy: null,
    error: null
  }
  const worktrees: WorktreesState = {
    repository: 'Demo',
    step: 10,
    enabled: true,
    worktrees: [
      { workspaceId: 'w0', name: 'Demo', branch: 'main', path: ids.root, slot: 0, offset: 0, current: true, main: true },
      { workspaceId: 'w1', name: 'fix-forecast', branch: 'agent/fix-forecast', path: 'C:\\src\\worktrees\\fix-forecast', slot: 1, offset: 10, current: false, main: false },
      { workspaceId: 'w2', name: 'add-todos', branch: 'agent/add-todos', path: 'C:\\src\\worktrees\\add-todos', slot: 2, offset: 20, current: false, main: false }
    ]
  }
  const report: AgentReport = {
    generatedAt: new Date(now).toISOString(),
    workspace: { root: ids.root, name: 'Demo', branch: 'main', portOffset: 0 },
    runs: [{ project: 'src/Demo.Api/Demo.Api.csproj', status: 'running', pid: 4242, urls: ['http://localhost:5096'], exitCode: null, lastError: null }],
    build: { target: 'Demo.slnx', action: 'build', status: 'failed', durationMs: 4200, errors: 1, warnings: 1, diagnostics: [] },
    tests: { status: 'failed', passed: 3, failed: 1, skipped: 1, durationMs: 4100, failures: [] }
  }
  const pubDir = `${ids.root}\\src\\Demo.Api\\Properties\\PublishProfiles`
  const publish: PublishState = {
    root: ids.root,
    profiles: [
      {
        file: `${pubDir}\\FolderProfile.pubxml`,
        name: 'FolderProfile',
        projectId: ids.api,
        target: 'folder',
        hasPassword: false,
        properties: { WebPublishMethod: 'FileSystem', PublishUrl: 'bin\\Release\\net11.0\\publish\\', DeleteExistingFiles: 'true', LastUsedBuildConfiguration: 'Release', TargetFramework: 'net11.0', RuntimeIdentifier: 'win-x64', SelfContained: 'true', PublishSingleFile: 'true', _TargetId: 'Folder' }
      },
      {
        file: `${pubDir}\\demo-api - Web Deploy.pubxml`,
        name: 'demo-api - Web Deploy',
        projectId: ids.api,
        target: 'webdeploy',
        hasPassword: true,
        properties: { WebPublishMethod: 'MSDeploy', MSDeployServiceURL: 'demo-api.scm.azurewebsites.net:443', DeployIisAppPath: 'demo-api', UserName: '$demo-api', SiteUrlToLaunchAfterPublish: 'https://demo-api.azurewebsites.net', LastUsedBuildConfiguration: 'Release', _TargetId: 'AzureWebDeploy' }
      },
      {
        file: `${pubDir}\\ContainerProfile.pubxml`,
        name: 'ContainerProfile',
        projectId: ids.api,
        target: 'container',
        hasPassword: false,
        properties: { WebPublishMethod: 'Container', ContainerPublishMethod: 'NetSdk', ContainerRegistry: 'demoacr.azurecr.io', ContainerRepository: 'demo-api', ContainerImageTags: 'latest;1.4.0', _TargetId: 'AzureContainerRegistry' }
      }
    ],
    listedAt: now - 5000,
    active: null,
    history: [
      { id: 'p2', file: `${pubDir}\\FolderProfile.pubxml`, profileName: 'FolderProfile', projectId: ids.api, projectName: 'Demo.Api', target: 'folder', startedAt: now - 180000, durationMs: 8400, status: 'succeeded', step: null, location: `${ids.root}\\src\\Demo.Api\\bin\\Release\\net11.0\\publish`, siteUrl: null, error: null, errors: 0, warnings: 1 },
      { id: 'p1', file: `${pubDir}\\FolderProfile.pubxml`, profileName: 'FolderProfile', projectId: ids.api, projectName: 'Demo.Api', target: 'folder', startedAt: now - 3600000, durationMs: 3100, status: 'failed', step: null, location: null, siteUrl: null, error: "CS0103: The name 'foo' does not exist in the current context", errors: 1, warnings: 0 }
    ],
    tools: { az: null, docker: '27.3.1', curl: '8.10.1', msdeploy: 'V3', checkedAt: now - 5000 },
    error: null
  }
  return {
    'publish.get': () => publish,
    'publish.tools': () => publish,
    'publish.azure': () => ({ resources: [], error: 'The Azure CLI (az) is not installed. Install it and run az login, or type the names in.' }),
    'scaffold.templates': () => ({ templates, error: null }),
    'scaffold.template': () => details,
    'containers.get': () => containers,
    'diag.get': () => diag,
    'diag.targets': () => ({
      targets: [
        { pid: 30432, name: 'Demo.Api', projectId: ids.api, commandLine: 'Demo.Api.exe' },
        { pid: 18244, name: 'Old', projectId: null, commandLine: 'dotnet Old.dll' }
      ]
    }),
    'worktrees.get': () => worktrees,
    'agent.report': () => report,
    'agent.bridge': () => ({ allowed: true, enabled: true }),
    'agent.run': () => ({ ...report, request: { action: 'build-test', ok: false, message: 'Build failed: 1 error(s), 1 warning(s).' } }),
    'files.list': (i) => {
      const dir = String(i.dir)
      const entry = (name: string, isDir = false) => ({ name, path: `${dir}\\${name}`, dir: isDir })
      if (/Demo\.Api$/.test(dir))
        return { entries: [entry('Controllers', true), entry('Properties', true), entry('appsettings.Development.json'), entry('appsettings.json'), entry('Demo.Api.csproj'), entry('Demo.Api.http'), entry('Dockerfile'), entry('Program.cs')], truncated: false }
      if (/Controllers$/.test(dir)) return { entries: [entry('TodosController.cs'), entry('WeatherForecastController.cs')], truncated: false }
      if (/Properties$/.test(dir)) return { entries: [entry('launchSettings.json')], truncated: false }
      if (dir === ids.root) return { entries: [entry('.github', true), entry('src', true), entry('tests', true), entry('.editorconfig'), entry('Demo.slnx'), entry('global.json'), entry('README.md')], truncated: false }
      return { entries: [], truncated: false }
    }
  }
}

const MOBILE_ID = `${ids.root}\\src\\Demo.Mobile\\Demo.Mobile.csproj`

export function installMock(): void {
  const now = Date.now()
  const handlers = new Map<string, ((payload: unknown) => void)[]>()
  const query = new URLSearchParams(location.search)
  const snap: Snapshot = sampleSnapshot({ runs: [runningApi(now)], ...failedBuild(now) })
  snap.prefs.favorites = ['src/Demo.Api/Demo.Api.csproj']
  // 15. A MAUI app, with devices, an emulator and a wireless phone for the Devices window.
  const mobile: ProjectInfo = {
    id: MOBILE_ID,
    name: 'Demo.Mobile',
    relPath: 'src/Demo.Mobile/Demo.Mobile.csproj',
    language: 'csharp',
    kind: 'maui',
    sdk: 'Microsoft.NET.Sdk',
    targetFrameworks: ['net11.0-android', 'net11.0-ios', 'net11.0-maccatalyst', 'net11.0-windows10.0.19041.0'],
    outputType: 'Exe',
    launchProfiles: [],
    runnable: true,
    packages: ['Microsoft.Maui.Controls'],
    userSecretsId: null,
    projectReferences: [],
    applicationId: 'com.demo.mobile'
  }
  snap.discovery?.projects.push(mobile)
  snap.discovery?.solutions[0]?.projectIds.push(mobile.id)
  snap.prefs.mauiFramework = { [mobile.relPath]: 'net11.0-android' }
  snap.prefs.androidDevice = 'emulator-5554'
  snap.prefs.adbRecent = ['192.168.1.42:41235', '192.168.1.57:5555']
  const maui: MauiState = {
    os: 'win32',
    sdk: { path: 'C:\\Program Files (x86)\\Android\\android-sdk', source: 'Visual Studio' },
    adb: { path: 'C:\\Program Files (x86)\\Android\\android-sdk\\platform-tools\\adb.exe', version: '1.0.41', error: null },
    emulator: 'C:\\Program Files (x86)\\Android\\android-sdk\\emulator\\emulator.exe',
    devices: [
      { serial: 'emulator-5554', state: 'device', model: 'sdk gphone64 x86 64', product: 'sdk_gphone64_x86_64', device: 'emu64xa', transportId: '3', kind: 'emulator', manufacturer: 'Google', androidVersion: '15', apiLevel: 35, avd: 'Pixel_8_API_35' },
      { serial: 'R58M12ABCDE', state: 'device', model: 'SM G991B', product: 'o1sxeea', device: 'o1s', transportId: '1', kind: 'usb', manufacturer: 'Samsung', androidVersion: '14', apiLevel: 34, avd: null },
      { serial: '192.168.1.42:41235', state: 'device', model: 'Pixel 7', product: 'panther', device: 'panther', transportId: '4', kind: 'wifi', manufacturer: 'Google', androidVersion: '16', apiLevel: 36, avd: null },
      { serial: 'ZY22H7KQ9F', state: 'unauthorized', model: null, product: null, device: null, transportId: '5', kind: 'usb', manufacturer: null, androidVersion: null, apiLevel: null, avd: null }
    ],
    avds: ['Pixel_8_API_35', 'Medium_Tablet_API_34'],
    mdns: { available: true, services: [{ name: 'adb-27181FDH2000XY-a1b2c3', type: 'connect', address: '192.168.1.42:41235' }, { name: 'adb-1A2B3C4D-Zz9Yy8', type: 'connect', address: '192.168.1.63:37811' }], error: null },
    apple: [],
    qr: query.get('qr') ? { name: 'orcanet-k3j9x2m1qp', password: 'Q7d9KxP2mZ4a', text: 'WIFI:T:ADB;S:orcanet-k3j9x2m1qp;P:Q7d9KxP2mZ4a;;', startedAt: now, status: 'waiting', message: null } : null,
    logcats: ['R58M12ABCDE'],
    checkedAt: now,
    busy: null,
    error: null,
    message: { ok: true, text: 'Connected to 192.168.1.42:41235 over Wi-Fi.' }
  }
  const buildLines: LogLine[] = [
    '── 7:49:27 PM dotnet build Demo.slnx -c Debug -nologo',
    '  Determining projects to restore...',
    '  All projects are up-to-date for restore.',
    "C:\\src\\Demo\\src\\Demo.Api\\Program.cs(12,5): error CS0103: The name 'foo' does not exist in the current context",
    "C:\\src\\Demo\\src\\Demo.Core\\Class1.cs(3,19): warning CS8618: Non-nullable property 'Name' must contain a non-null value",
    'Build FAILED.',
    '── failed in 4.2s (exit code 1)'
  ].map((text, i) => ({
    seq: 1000 + i,
    at: now - 30000 + i * 500,
    stream: text.startsWith('──') ? 'sys' : 'out',
    level: /error/.test(text) ? 'error' : /warning/.test(text) ? 'warn' : text.startsWith('──') ? 'debug' : 'none',
    text
  }))
  const logs: Record<string, LogLine[]> = { [ids.api]: apiLogs(now), build: buildLines }
  const extra = { ...featureSamples(now), ...devstackSamples(now) }
  const answers: Record<string, (input: Record<string, unknown>) => unknown> = {
    ...extra,
    'ctx.refresh': () => snap,
    'logs.get': (i) => ({ lines: logs[i.source as string] ?? [] }),
    'logs.entry': (i) => ({ text: (logs[i.source as string] ?? []).filter((l) => l.seq >= (i.seq as number)).slice(0, 3).map((l) => l.text).join('\n') }),
    'prefs.set': (i) => Object.assign(snap.prefs, i),
    'prefs.toggle': (i) => {
      const list = snap.prefs[i.list as 'favorites' | 'startup']
      const at = list.indexOf(i.relPath as string)
      at >= 0 ? list.splice(at, 1) : list.push(i.relPath as string)
      return snap.prefs
    },
    'maui.get': () => maui,
    'maui.devices': () => maui,
    'adb.qrStart': () => ({ ...maui, qr: { name: 'orcanet-k3j9x2m1qp', password: 'Q7d9KxP2mZ4a', text: 'WIFI:T:ADB;S:orcanet-k3j9x2m1qp;P:Q7d9KxP2mZ4a;;', startedAt: Date.now(), status: 'waiting', message: null } }),
    'adb.qrCancel': () => ({ ...maui, qr: null }),
    'proc.list': () => ({
      processes: [
        { pid: 18244, ppid: 1, name: 'dotnet.exe', commandLine: '"C:\\Program Files\\dotnet\\dotnet.exe" exec C:\\src\\Old\\bin\\Debug\\net9.0\\Old.dll', buildServer: false },
        { pid: 9120, ppid: 1, name: 'dotnet.exe', commandLine: '"C:\\Program Files\\dotnet\\dotnet.exe" MSBuild.dll /nodemode:1 /nodeReuse:true', buildServer: true }
      ]
    }),
    'apps.list': () => {
      const now = Date.now()
      const app = (a: Partial<DotnetApp> & Pick<DotnetApp, 'pid' | 'name'>): DotnetApp => ({
        ppid: 1, exe: '', commandLine: a.name, kind: 'app', ports: [], memory: null, startedAt: null, projectId: null, projectName: null, root: null, runProjectId: null, ...a
      })
      return {
        apps: [
          app({ pid: 30432, ppid: 4242, name: 'Demo.Api.exe', exe: `${ids.root}\\src\\Demo.Api\\bin\\Debug\\net9.0\\Demo.Api.exe`, ports: [5096, 7096], memory: 96 * 1048576, startedAt: now - 40000, projectId: ids.api, projectName: 'Demo.Api', root: ids.root, runProjectId: ids.api }),
          app({ pid: 21876, ppid: 20112, name: 'Demo.Api.exe', exe: `${ids.root}-feature\\src\\Demo.Api\\bin\\Debug\\net9.0\\Demo.Api.exe`, ports: [5106], memory: 88 * 1048576, startedAt: now - 3600000, projectId: `${ids.root}-feature\\src\\Demo.Api\\Demo.Api.csproj`, projectName: 'Demo.Api', root: `${ids.root}-feature` }),
          app({ pid: 18244, name: 'dotnet.exe', commandLine: '"C:\\Program Files\\dotnet\\dotnet.exe" exec C:\\src\\Old\\bin\\Debug\\net9.0\\Old.dll', ports: [5001], memory: 61 * 1048576, startedAt: now - 86400000 * 2 }),
          app({ pid: 4242, ppid: 1, name: 'dotnet.exe', kind: 'launcher', commandLine: `dotnet run --project ${ids.api} --launch-profile http`, memory: 74 * 1048576, startedAt: now - 52000, projectId: ids.api, projectName: 'Demo.Api', root: ids.root, runProjectId: ids.api }),
          app({ pid: 9120, name: 'dotnet.exe', kind: 'build-server', commandLine: '"C:\\Program Files\\dotnet\\dotnet.exe" MSBuild.dll /nodemode:1 /nodeReuse:true', memory: 140 * 1048576, startedAt: now - 7200000 })
        ]
      }
    },
    'apps.stopInstances': () => ({ stopped: 2, message: 'Stopped 2 instances of Demo.Api (1 started here, 1 started elsewhere).' })
  }
  const orca = {
    api: { major: 1, minor: 10 },
    locale: 'en',
    on: () => ({ dispose() {} }),
    plugin: {
      request: async (name: string, input: Record<string, unknown> = {}) => {
        await new Promise((r) => setTimeout(r, 40))
        const answer = answers[name]
        if (!answer) return { ok: true }
        return answer(input)
      },
      on: (event: string, handler: (payload: unknown) => void) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler])
        return { dispose() {} }
      }
    },
    shell: { openExternal: async () => ({ opened: true }) }
  }
  ;(globalThis as unknown as { orca: unknown }).orca = orca
  document.documentElement.classList.add(query.get('theme') === 'light' ? 'light' : 'dark')
  // ?tool=errors|output|processes&expand=1 opens a view for screenshots.
  try {
    localStorage.setItem(
      'orcanet.vs.ui.v1',
      JSON.stringify({
        tool: query.get('tool') ?? 'output',
        split: 0.45,
        ...(query.get('maui') ? { target: MOBILE_ID } : {}),
        toggled: query.get('expand') ? [`prj:${ids.api}`, `props:${ids.api}`, `deps:${ids.api}`] : []
      })
    )
  } catch {
    // No storage for file:// pages in some browsers.
  }
}
