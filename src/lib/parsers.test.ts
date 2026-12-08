// Pure parser tests: `orca plugin test .` runs them in Node.
import { assert, test } from 'orca/testing'
import { classifyProject, parseLaunchSettings, parseProjectXml, parseSln, parseSlnx } from './discovery.ts'
import { findLocation, LineSplitter, LogBuffer, parseLine } from './logs.ts'
import { DiagnosticCollector, parseDiagnostic } from './msbuild.ts'

const kindOf = (xml: string, razor = false) => classifyProject(parseProjectXml(xml), razor)

test('classifies project kinds from the project file', () => {
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'), 'web')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk.Web"></Project>', true), 'blazor')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk.BlazorWebAssembly"></Project>'), 'blazor')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk.Worker"></Project>'), 'worker')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>'), 'console')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk"></Project>'), 'library')
  assert.equal(
    kindOf('<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17" /></ItemGroup></Project>'),
    'test'
  )
  assert.equal(kindOf('<Project Sdk="MSTest.Sdk/3.6.0"></Project>'), 'test')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk"><Sdk Name="Aspire.AppHost.Sdk" Version="9.0.0" /><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>'), 'aspire')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><UseMaui>true</UseMaui><OutputType>Exe</OutputType></PropertyGroup></Project>'), 'maui')
  assert.equal(kindOf('<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>WinExe</OutputType><UseWPF>true</UseWPF></PropertyGroup></Project>'), 'desktop')
})

test('reads target frameworks, last value wins', () => {
  const facts = parseProjectXml(
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>net8.0;net9.0</TargetFrameworks></PropertyGroup></Project>'
  )
  assert.deepEqual(facts.targetFrameworks, ['net8.0', 'net9.0'])
  assert.deepEqual(parseProjectXml('<Project><PropertyGroup><TargetFramework>$(Tfm)</TargetFramework></PropertyGroup></Project>').targetFrameworks, [])
})

test('parses launchSettings.json with comments and trailing commas', () => {
  const profiles = parseLaunchSettings(`{
    // a comment
    "profiles": {
      "http": { "commandName": "Project", "applicationUrl": "http://localhost:5000", "environmentVariables": { "ASPNETCORE_ENVIRONMENT": "Development" }, },
      "IIS Express": { "commandName": "IISExpress" },
      "Docker": { "commandName": "Docker", "url": "http://x//y" }
    }
  }`)
  assert.deepEqual(
    profiles.map((p) => [p.name, p.runnable, p.environment ?? null]),
    [
      ['http', true, 'Development'],
      ['IIS Express', false, null],
      ['Docker', false, null]
    ]
  )
  assert.deepEqual(parseLaunchSettings('not json'), [])
})

test('lists projects in .sln and .slnx files with their solution folders', () => {
  const sln = [
    'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Api", "src\\Api\\Api.csproj", "{AAAA0001-0000-0000-0000-000000000000}"',
    'EndProject',
    'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Tool", "Tool\\Tool.csproj", "{AAAA0002-0000-0000-0000-000000000000}"',
    'EndProject',
    'Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "src", "src", "{BBBB0001-0000-0000-0000-000000000000}"',
    'EndProject',
    'Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "web", "web", "{BBBB0002-0000-0000-0000-000000000000}"',
    'EndProject',
    'Global',
    '\tGlobalSection(NestedProjects) = preSolution',
    '\t\t{AAAA0001-0000-0000-0000-000000000000} = {BBBB0002-0000-0000-0000-000000000000}',
    '\t\t{BBBB0002-0000-0000-0000-000000000000} = {BBBB0001-0000-0000-0000-000000000000}',
    '\tEndGlobalSection',
    'EndGlobal'
  ].join('\r\n')
  assert.deepEqual(parseSln(sln), [
    { path: 'src\\Api\\Api.csproj', folder: 'src/web' },
    { path: 'Tool\\Tool.csproj', folder: '' }
  ])
  assert.deepEqual(
    parseSlnx('<Solution><Folder Name="/src/"><Project Path="src/Api/Api.csproj" /></Folder><Project Path="lib/Lib.fsproj"/></Solution>'),
    [
      { path: 'src/Api/Api.csproj', folder: 'src' },
      { path: 'lib/Lib.fsproj', folder: '' }
    ]
  )
})

test('parses MSBuild diagnostics', () => {
  const d = parseDiagnostic(
    "C:\\src\\Api\\Program.cs(12,5): error CS0103: The name 'foo' does not exist in the current context [C:\\src\\Api\\Api.csproj]"
  )
  assert.deepEqual(d, {
    severity: 'error',
    code: 'CS0103',
    message: "The name 'foo' does not exist in the current context",
    file: 'C:\\src\\Api\\Program.cs',
    line: 12,
    column: 5,
    project: 'C:\\src\\Api\\Api.csproj'
  })
  const nuget = parseDiagnostic('  C:\\src\\Api\\Api.csproj : error NU1101: Unable to find package Foo. [C:\\src\\Demo.sln]')
  assert.equal(nuget?.file, 'C:\\src\\Api\\Api.csproj')
  assert.equal(nuget?.line, null)
  const tool = parseDiagnostic('MSBUILD : error MSB1009: Project file does not exist.')
  assert.equal(tool?.file, null)
  assert.equal(tool?.code, 'MSB1009')
  const tfm = parseDiagnostic('/src/a.cs(1,2,1,9): warning CS8618: Non-nullable [/src/a.csproj::TargetFramework=net8.0]')
  assert.equal(tfm?.project, '/src/a.csproj')
  assert.equal(tfm?.severity, 'warning')
  assert.equal(parseDiagnostic('Build succeeded.'), null)
  assert.equal(parseDiagnostic('    0 Error(s)'), null)
})

test('drops the diagnostics MSBuild repeats in its summary', () => {
  const c = new DiagnosticCollector()
  const line = 'C:\\a.cs(1,1): warning CS0168: unused [C:\\a.csproj]'
  c.add(line)
  c.add(line)
  c.add('C:\\a.cs(2,1): error CS0103: missing [C:\\a.csproj]')
  assert.equal(c.items.length, 2)
  assert.equal(c.errors, 1)
  assert.equal(c.warnings, 1)
})

test('classifies log lines from common .NET formats', () => {
  assert.equal(parseLine('info: Microsoft.Hosting.Lifetime[14]', 'out', null).level, 'info')
  const cont = parseLine('      Now listening on: http://localhost:5000', 'out', 'info')
  assert.equal(cont.level, 'info')
  assert.equal(cont.cont, true)
  assert.equal(parseLine('fail: Microsoft.AspNetCore[1]', 'out', null).level, 'error')
  assert.equal(parseLine('[12:00:01 WRN] Slow request', 'out', null).level, 'warn')
  assert.equal(parseLine('\x1b[41m\x1b[30mfail\x1b[39m\x1b[22m\x1b[49m: X[0]', 'out', null).level, 'error')
  const clef = parseLine('{"@t":"2024-01-01T00:00:00Z","@mt":"Hello {Name}","@l":"Error","@x":"System.Exception: x\\n   at A.B()"}', 'out', null)
  assert.equal(clef.level, 'error')
  assert.deepEqual(clef.extra, ['System.Exception: x', '   at A.B()'])
  const msJson = parseLine('{"EventId":0,"LogLevel":"Warning","Category":"App","Message":"careful"}', 'out', null)
  assert.equal(msJson.level, 'warn')
  assert.equal(msJson.text, 'careful')
  assert.equal(msJson.category, 'App')
  assert.equal(parseLine('Unhandled exception. System.InvalidOperationException: boom', 'out', null).level, 'error')
  assert.equal(parseLine('Hello, World!', 'out', null).level, 'none')
  assert.equal(parseLine('something on stderr', 'err', null).level, 'warn')
})

test('groups an entry with its continuation lines and finds its source location', () => {
  let seq = 0
  const buffer = new LogBuffer(100, () => ++seq)
  buffer.add('fail: App[0]', 'out')
  buffer.add('      System.Exception: boom', 'out')
  buffer.add('         at Program.Main() in C:\\src\\App\\Program.cs:line 22', 'out')
  buffer.add('info: App[1]', 'out')
  const entry = buffer.entry(2)
  assert.equal(entry.length, 3)
  assert.equal(entry[0].text, 'App[0]')
  assert.deepEqual(findLocation(entry.map((l) => l.text).join('\n')), { file: 'C:\\src\\App\\Program.cs', line: 22 })
  assert.equal(buffer.drain().length, 4)
  assert.equal(buffer.drain().length, 0)
})

test('keeps the buffer bounded and splits chunks into lines', () => {
  let seq = 0
  const buffer = new LogBuffer(3, () => ++seq)
  for (let i = 0; i < 10; i++) buffer.add(`line ${i}`, 'out')
  assert.deepEqual(buffer.tail(10).map((l) => l.text), ['line 7', 'line 8', 'line 9'])
  const splitter = new LineSplitter()
  assert.deepEqual(splitter.push('a\r\nb'), ['a'])
  assert.deepEqual(splitter.push('c\nd\n'), ['bc', 'd'])
  assert.deepEqual(splitter.flush(), [])
})
