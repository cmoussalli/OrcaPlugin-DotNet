// Parser tests for features 10–13: dotnet new listings and help, docker ps and compose files,
// Dockerfile contexts, Aspire AppHosts, dotnet-counters CSV, and worktree ports.
import { assert, test } from 'orca/testing'
import { composeProjectName, dockerfileSources, imageTag, parseAppHost, parseCompose, parseDockerPs, parseLabels, publishedPorts } from './containers.ts'
import { CounterCsv, parseCounterLine, parseTraceProfiles, sampleOf, toolDuration } from './counters.ts'
import { parseLaunchSettings, parseProjectReferences, parseSolutionItems, workflowName } from './discovery.ts'
import { appProcess } from './proc.ts'
import { assignSlots, portsOf, shiftEnv, shiftUrls, splitArgs } from './ports.ts'
import { parseTemplateHelp, parseTemplateList, templateArgs, validItemName } from './templates.ts'

// ------------------------------------------------------------------ 10. Scaffolding

const LIST = `Warning: Failed to load host data in C:\\Program Files\\dotnet\\templates\\2.1.35\\x.nupkg
These templates matched your input:

Template Name       Short Name                          Language    Type      Author         Tags
------------------  ----------------------------------  ----------  --------  -------------  ------------------------
.NET MAUI Blazo...  maui-blazor-web                     [C#]        solution  Microsoft      MAUI/Android/Blazor
API Controller      apicontroller                       [C#]        item      Microsoft      Web/ASP.NET
ASP.NET Core Empty  web                                 [C#],F#     project   Microsoft      Web/Empty
Console App         console                             [C#],F#,VB  project   Microsoft      Common/Console
Solution File       sln,solution                                    solution  Microsoft      Solution

`

test('parses the dotnet new template table by its column rulers', () => {
  const t = parseTemplateList(LIST)
  assert.equal(t.length, 5)
  assert.deepEqual(t[2], { name: 'ASP.NET Core Empty', shortNames: ['web'], languages: ['C#', 'F#'], defaultLanguage: 'C#', type: 'project', author: 'Microsoft', tags: ['Web', 'Empty'] })
  assert.deepEqual(t[3].languages, ['C#', 'F#', 'VB'])
  assert.deepEqual(t[4].shortNames, ['sln', 'solution'])
  assert.deepEqual(t[4].languages, [])
  assert.equal(t[1].type, 'item')
  assert.deepEqual(parseTemplateList('No templates found.'), [])
})

const HELP = `ASP.NET Core Web API (C#)
Author: Microsoft
Description: A project template for creating a RESTful Web API.

Usage:
  dotnet new webapi [options] [template options]

Options:
  -n, --name <name>       The name for the output being created.
  -o, --output <output>   Location to place the generated output.

Template options:
  -au, --auth <IndividualB2C|None|SingleOrg|Windows>      The type of authentication to use
                                                          Type: choice
                                                            None           No authentication
                                                            SingleOrg      Organizational authentication for a single tenant
                                                          Default: None
  --aad-b2c-instance <aad-b2c-instance>                   The Azure Active Directory B2C instance to connect to (use with
                                                          IndividualB2C auth).
                                                          Type: string
                                                          Default: https://qualified.domain.name.b2clogin.com/
  -r, --org-read-access                                   Whether or not to allow this application read access to the directory.
                                                          Type: bool
                                                          Default: false
  -f, --framework <net10.0|net11.0|net8.0>                The target framework for the project.
                                                          Type: choice
                                                            net11.0
                                                            net10.0        Target net10.0
                                                          Default: net11.0
`

test('reads template options, types, choices and defaults from --help', () => {
  const d = parseTemplateHelp(HELP, 'webapi')
  assert.equal(d.title, 'ASP.NET Core Web API (C#)')
  assert.equal(d.description, 'A project template for creating a RESTful Web API.')
  assert.deepEqual(d.options.map((o) => [o.name, o.alias, o.type, o.default]), [
    ['auth', '-au', 'choice', 'None'],
    ['aad-b2c-instance', null, 'string', 'https://qualified.domain.name.b2clogin.com/'],
    ['org-read-access', '-r', 'bool', 'false'],
    ['framework', '-f', 'choice', 'net11.0']
  ])
  assert.deepEqual(d.options[0].choices.map((c) => c.value), ['None', 'SingleOrg'])
  assert.deepEqual(d.options[3].choices, [{ value: 'net11.0', description: '' }, { value: 'net10.0', description: 'Target net10.0' }])
  assert.match(d.options[1].description, /connect to \(use with IndividualB2C auth\)\.$/)
})

test('passes only the options that differ from their defaults', () => {
  const d = parseTemplateHelp(HELP, 'webapi')
  assert.deepEqual(templateArgs(d.options, { auth: 'None', framework: 'net10.0', 'org-read-access': true, 'aad-b2c-instance': '' }), [
    '--org-read-access',
    'true',
    '--framework',
    'net10.0'
  ])
  assert.ok(validItemName('Demo.Api'))
  assert.ok(!validItemName('../evil'))
  assert.ok(!validItemName('1st'))
})

test('reads ProjectReference paths', () => {
  const xml = `<Project><ItemGroup><ProjectReference Include="..\\Demo.Core\\Demo.Core.csproj" /><ProjectReference Include="$(Root)x.csproj"/></ItemGroup></Project>`
  assert.deepEqual(parseProjectReferences(xml), ['..\\Demo.Core\\Demo.Core.csproj'])
})

// ------------------------------------------------------------------ 11. Containers and Aspire

test('parses docker ps JSON lines, labels and ports', () => {
  const line = JSON.stringify({
    ID: 'ce3aad3cf032',
    Image: 'redis:7',
    Labels: 'com.docker.compose.project=demo,com.docker.compose.service=cache,com.docker.compose.project.config_files=C:\\src\\demo\\compose.yaml,desc=a,b',
    Names: 'demo-cache-1',
    Ports: '0.0.0.0:6379->6379/tcp, [::]:6379->6379/tcp',
    State: 'running',
    Status: 'Up 2 hours',
    CreatedAt: '2026-12-01 18:48:19 +0400 +04'
  })
  const [c] = parseDockerPs(`${line}\nnot json\n`)
  assert.equal(c.name, 'demo-cache-1')
  assert.equal(c.composeProject, 'demo')
  assert.equal(c.composeService, 'cache')
  assert.deepEqual(c.composeFiles, ['C:\\src\\demo\\compose.yaml'])
  assert.equal(parseLabels('a=1,desc=x,y').desc, 'x,y')
  assert.deepEqual(publishedPorts(c.ports), [6379])
})

test('lists compose services and the default project name', () => {
  const yaml = `name: shop
services:
  api:
    build: .
    ports: ["8080:8080"]
  # a comment
  "db":
    image: postgres
volumes:
  data: {}
`
  assert.deepEqual(parseCompose(yaml), { name: 'shop', services: ['api', 'db'] })
  assert.deepEqual(parseCompose('version: "3"\n').services, [])
  assert.equal(composeProjectName('My App.v2'), 'myappv2')
})

test('finds what a Dockerfile copies, and suggests a tag', () => {
  const df = `FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY ["src/Demo.Api/Demo.Api.csproj", "src/Demo.Api/"]
COPY --from=build /app/publish .
COPY --chown=app src/Demo.Core/ \\
     src/Demo.Core/
COPY . .
ADD https://example.com/x.tgz /tmp/
`
  assert.deepEqual(dockerfileSources(df), ['src/Demo.Api/Demo.Api.csproj', 'src/Demo.Core/'])
  assert.equal(imageTag('Demo.Api'), 'demo.api:dev')
})

test('reads the resources of an Aspire AppHost', () => {
  const code = `var builder = DistributedApplication.CreateBuilder(args);

var cache = builder.AddRedis("cache");
var postgres = builder.AddPostgres("pg").WithDataVolume();
var db = postgres.AddDatabase("appdb");
// builder.AddRabbitMQ("old");
var api = builder.AddProject<Projects.Demo_Api>("api")
    .WithReference(cache)
    .WithReference(db)
    .WaitFor(db);

builder.AddNpmApp("web", "../web").WithReference(api);
builder.Build().Run();
`
  const r = parseAppHost(code)
  assert.deepEqual(r.map((x) => [x.name, x.type, x.kind, x.parent]), [
    ['cache', 'Redis', 'container', null],
    ['pg', 'Postgres', 'container', null],
    ['appdb', 'Database', 'database', 'pg'],
    ['api', 'Project', 'project', null],
    ['web', 'NpmApp', 'executable', null]
  ])
  assert.equal(r[3].projectName, 'Demo.Api')
  assert.deepEqual(r[3].references, ['cache', 'appdb'])
  assert.deepEqual(r[4].references, ['api'])
  assert.equal(r[0].line, 3)
})

// ------------------------------------------------------------------ 12. Diagnostics

test('parses dotnet-counters CSV lines, tags and units', () => {
  const row = parseCounterLine('12/06/2026 21:07:52,Microsoft.AspNetCore.Hosting,http.server.request.duration (s)[http.route=/x;Percentile=95],Metric,0.0123')!
  assert.equal(row.provider, 'Microsoft.AspNetCore.Hosting')
  assert.equal(row.name, 'http.server.request.duration (s)')
  assert.equal(row.tags.Percentile, '95')
  assert.equal(row.value, 0.0123)
  assert.equal(parseCounterLine('Timestamp,Provider,Counter Name,Counter Type,Mean/Increment'), null)
  // A culture whose timestamp has a comma.
  assert.equal(parseCounterLine('06.12.2026, 21:07:52,System.Runtime,dotnet.timer.count ({timer}),Metric,3')!.provider, 'System.Runtime')
})

test('folds an interval of System.Runtime meters into chart values', () => {
  const lines = [
    'T,System.Runtime,dotnet.process.cpu.count ({cpu}),Metric,4',
    'T,System.Runtime,dotnet.process.cpu.time (s / 1 sec)[cpu.mode=user],Rate,0.3',
    'T,System.Runtime,dotnet.process.cpu.time (s / 1 sec)[cpu.mode=system],Rate,0.1',
    'T,System.Runtime,dotnet.process.memory.working_set (By),Metric,67108864',
    'T,System.Runtime,dotnet.gc.last_collection.heap.size (By)[gc.heap.generation=gen0],Metric,1048576',
    'T,System.Runtime,dotnet.gc.last_collection.heap.size (By)[gc.heap.generation=gen2],Metric,2097152',
    'T,System.Runtime,dotnet.gc.collections ({collection} / 1 sec)[gc.heap.generation=gen0],Rate,2',
    'T,System.Runtime,dotnet.thread_pool.thread.count ({thread}),Metric,7',
    'T,Microsoft.AspNetCore.Hosting,http.server.active_requests ({request})[http.request.method=GET],Metric,1',
    'T,Microsoft.AspNetCore.Hosting,http.server.request.duration (s)[http.route=/a;Percentile=95],Metric,0.02',
    'T,Microsoft.AspNetCore.Hosting,http.server.request.duration (s)[http.route=/b;Percentile=95],Metric,0.05'
  ].map((l) => parseCounterLine(l)!)
  assert.deepEqual(sampleOf(lines, 8), { cpu: 10, workingSet: 64, gcHeap: 3, gcRate: 2, threads: 7, activeRequests: 1, requestP95: 50, exceptions: 0, allocRate: 0 })
  const legacy = ['T,System.Runtime,CPU Usage (%),Metric,12.5', 'T,System.Runtime,Working Set (MB),Metric,80', 'T,Microsoft.AspNetCore.Hosting,Request Rate (Count / 1 sec),Rate,30'].map((l) => parseCounterLine(l)!)
  const v = sampleOf(legacy, 8)
  assert.deepEqual([v.cpu, v.workingSet, v.requestRate], [12.5, 80, 30])
})

test('yields a sample per timestamp from CSV cut anywhere', () => {
  const csv = new CounterCsv(1)
  const text =
    'Timestamp,Provider,Counter Name,Counter Type,Mean/Increment\n' +
    'A,System.Runtime,dotnet.thread_pool.thread.count ({thread}),Metric,3\n' +
    'A,System.Runtime,dotnet.process.memory.working_set (By),Metric,1048576\n' +
    'B,System.Runtime,dotnet.thread_pool.thread.count ({thread}),Metric,4\n'
  const out = [...csv.push(text.slice(0, 100), 1), ...csv.push(text.slice(100), 2)]
  assert.equal(out.length, 1)
  assert.equal(out[0].values.threads, 3)
  assert.equal(out[0].values.workingSet, 1)
  const rest = csv.flush(3)
  assert.equal(rest.length, 1)
  assert.equal(rest[0].values.threads, 4)
})

test('formats tool durations and reads trace profiles', () => {
  assert.equal(toolDuration(10), '00:00:00:10')
  assert.equal(toolDuration(3725), '00:01:02:05')
  const profiles = parseTraceProfiles(`dotnet-trace profiles:
\tdotnet-common                        - Lightweight .NET runtime diagnostics designed to stay low overhead.
\t                                       Includes GC, AssemblyLoader, Loader, JIT
\tdotnet-sampled-thread-time (collect) - Samples .NET thread stacks (~100 Hz).
\tgc-verbose                           - Tracks GC collections and samples object allocations.
\tcpu-sampling (collect-linux)         - Kernel CPU sampling events for measuring CPU usage.
`)
  assert.deepEqual(profiles.map((p) => p.name), ['dotnet-common', 'dotnet-sampled-thread-time', 'gc-verbose'])
})

test('finds the app process below dotnet run and dotnet watch', () => {
  const p = (pid: number, ppid: number, name: string, commandLine: string, buildServer = false) => ({ pid, ppid, name, commandLine, buildServer })
  const all = [
    p(10, 1, 'dotnet.exe', '"C:\\dotnet\\dotnet.exe" run --project Api.csproj'),
    p(11, 10, 'dotnet.exe', '"C:\\dotnet\\dotnet.exe" "C:\\dotnet\\sdk\\MSBuild.dll" /nodemode:1', true),
    p(12, 10, 'Demo.Api.exe', 'C:\\src\\bin\\Demo.Api.exe'),
    p(20, 1, 'dotnet.exe', 'dotnet watch run --project Web.csproj'),
    p(21, 20, 'dotnet.exe', 'dotnet exec C:\\sdk\\DotnetTools\\dotnet-watch\\dotnet-watch.dll'),
    p(22, 21, 'dotnet.exe', 'dotnet C:\\src\\bin\\Demo.Web.dll')
  ]
  assert.equal(appProcess(all, 10, 'Demo.Api')?.pid, 12)
  assert.equal(appProcess(all, 20, 'Demo.Web')?.pid, 22)
  assert.equal(appProcess(all, 99, 'X'), null)
})

// ------------------------------------------------------------------ 13. Worktree ports

test('shifts local URLs and environment values by the worktree offset', () => {
  assert.equal(shiftUrls('https://localhost:7103;http://localhost:5096', 10), 'https://localhost:7113;http://localhost:5106')
  assert.equal(shiftUrls('http://*:5000;http://example.com:80', 20), 'http://*:5020;http://example.com:80')
  assert.equal(shiftUrls('http://localhost:5096', 0), 'http://localhost:5096')
  assert.deepEqual(shiftEnv({ ASPIRE_DASHBOARD_OTLP_ENDPOINT_URL: 'https://localhost:21275', ASPNETCORE_ENVIRONMENT: 'Development' }, 10), {
    ASPIRE_DASHBOARD_OTLP_ENDPOINT_URL: 'https://localhost:21285',
    ASPNETCORE_ENVIRONMENT: 'Development'
  })
  assert.deepEqual(portsOf('https://localhost:7103;http://127.0.0.1:5096;http://x.org:1'), [7103, 5096])
  assert.deepEqual(splitArgs(`--seed "two words" 'x y' --flag`), ['--seed', 'two words', 'x y', '--flag'])
})

test('gives the main checkout slot 0 and the other worktrees stable slots', () => {
  const ws = [
    { key: 'c:\\repo', main: true },
    { key: 'c:\\wt\\b', main: false },
    { key: 'c:\\wt\\a', main: false }
  ]
  assert.deepEqual(assignSlots(ws, {}), { 'c:\\repo': 0, 'c:\\wt\\a': 1, 'c:\\wt\\b': 2 })
  // A stored slot is kept; a duplicate or the main checkout's stale value is not.
  assert.deepEqual(assignSlots(ws, { 'c:\\wt\\b': 5, 'c:\\wt\\a': 5, 'c:\\repo': 3 }), { 'c:\\repo': 0, 'c:\\wt\\a': 5, 'c:\\wt\\b': 1 })
  // A new worktree takes the smallest free slot.
  assert.deepEqual(assignSlots([...ws, { key: 'c:\\wt\\c', main: false }], { 'c:\\wt\\a': 1, 'c:\\wt\\b': 3 })['c:\\wt\\c'], 2)
})

test('leaves absent launch profile fields out instead of setting them to undefined', () => {
  const [p] = parseLaunchSettings('{ "profiles": { "console": { "commandName": "Project" } } }')
  assert.deepEqual(Object.keys(p).sort(), ['commandName', 'environmentVariables', 'name', 'runnable'])
})

// ------------------------------------------------------------------ Solution Explorer files

test('reads Solution Items from .slnx and .sln files', () => {
  const slnx = `<Solution>
  <Folder Name="/Solution Items/">
    <File Path="README.md" />
    <File Path=".github/workflows/ci.yml" />
  </Folder>
  <Folder Name="/src/">
    <Project Path="src/Api/Api.csproj" />
  </Folder>
  <File Path="Directory.Build.props" />
</Solution>`
  assert.deepEqual(parseSolutionItems(slnx, true), [
    { path: 'README.md', folder: 'Solution Items' },
    { path: '.github/workflows/ci.yml', folder: 'Solution Items' },
    { path: 'Directory.Build.props', folder: '' }
  ])
  const sln = `Microsoft Visual Studio Solution File, Format Version 12.00
Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "Solution Items", "Solution Items", "{AAAAAAAA-0000-0000-0000-000000000001}"
	ProjectSection(SolutionItems) = preProject
		.editorconfig = .editorconfig
		global.json = global.json
	EndProjectSection
EndProject
Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "workflows", "workflows", "{AAAAAAAA-0000-0000-0000-000000000002}"
	ProjectSection(SolutionItems) = preProject
		.github\\workflows\\ci.yml = .github\\workflows\\ci.yml
	EndProjectSection
EndProject
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Api", "src\\Api\\Api.csproj", "{BBBBBBBB-0000-0000-0000-000000000001}"
EndProject
Global
	GlobalSection(NestedProjects) = preSolution
		{AAAAAAAA-0000-0000-0000-000000000002} = {AAAAAAAA-0000-0000-0000-000000000001}
	EndGlobalSection
EndGlobal
`
  assert.deepEqual(parseSolutionItems(sln, false), [
    { path: '.editorconfig', folder: 'Solution Items' },
    { path: 'global.json', folder: 'Solution Items' },
    { path: '.github\\workflows\\ci.yml', folder: 'Solution Items/workflows' }
  ])
  assert.equal(workflowName('name: "CI build"\non: [push]\njobs:\n  build:\n    name: Build\n'), 'CI build')
  assert.equal(workflowName('on: push\n'), null)
})
