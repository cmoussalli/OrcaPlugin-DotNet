// Parser tests for features 5–9: .http files, TRX and Cobertura, NuGet JSON and CPM, EF output,
// SDK listings, global.json, dev-certs, launchSettings and user secrets.
import { assert, test } from 'orca/testing'
import {
  devCertState,
  flattenSecrets,
  parseGlobalJson,
  parseListRuntimes,
  parseListSdks,
  parseUserSecretsId,
  setProfileEnvironment,
  updateGlobalJson
} from './config.ts'
import { efError, parseContexts, parseEfVersion, parseMigrations, splitEfOutput, validMigrationName } from './ef.ts'
import { jsonPath, parseHttpEnv, parseHttpFile, resolve } from './httpfile.ts'
import {
  compareVersions,
  isCentrallyManaged,
  mergeConfigs,
  mergePackageInfo,
  parseCentralVersions,
  parseNugetConfig,
  parseNupkgName,
  parsePackageList,
  setCentralVersion,
  setSourceDisabled
} from './nuget.ts'
import { filterFor, mergeCobertura, parseDuration, parseListTests, parseTrx, splitTestName } from './testing.ts'
import { answered, candidates, reachable } from './links.ts'

// ------------------------------------------------------------------ 5. .http files and endpoints

const HTTP = `@host = http://localhost:5096
@api = {{host}}/api

GET {{host}}/weatherforecast/
Accept: application/json

### Create a todo
# @name create
POST {{api}}/todos HTTP/1.1
Content-Type: application/json
X-Trace: {{$guid}}

{
  "title": "{{title}}"
}

###
// a comment
{{api}}/todos/{{create.response.body.$.id}}
    ?expand=true
    &x=1
`

test('parses requests, names, headers and bodies from a .http file', () => {
  const f = parseHttpFile(HTTP)
  assert.deepEqual(f.variables, { host: 'http://localhost:5096', api: '{{host}}/api' })
  assert.equal(f.requests.length, 3)
  const [get, post, bare] = f.requests
  assert.deepEqual([get.method, get.url, get.line, get.name], ['GET', '{{host}}/weatherforecast/', 4, null])
  assert.deepEqual(get.headers, [['Accept', 'application/json']])
  assert.equal(post.name, 'create')
  assert.equal(post.method, 'POST')
  assert.equal(post.url, '{{api}}/todos')
  assert.equal(post.body, '{\n  "title": "{{title}}"\n}')
  assert.equal(bare.method, 'GET')
  assert.equal(bare.url, '{{api}}/todos/{{create.response.body.$.id}}?expand=true&x=1')
})

test('resolves file, environment, dynamic and response variables', () => {
  const f = parseHttpFile(HTTP)
  const env = parseHttpEnv([
    '{ "$shared": { "title": "shared" }, "dev": { "title": "from dev" } }',
    '{ "dev": { "secret": "s3" } }'
  ])
  assert.deepEqual(env.dev, { title: 'from dev', secret: 's3' })
  const ctx = {
    fileVariables: f.variables,
    env: { ...env.$shared, ...env.dev },
    processEnv: { HOME_DIR: '/home/me' },
    responses: { create: { status: 201, headers: [['Location', '/todos/7']] as [string, string][], body: '{"id":7,"tags":["a","b"]}' } }
  }
  assert.equal(resolve(f.requests[1].url, ctx).text, 'http://localhost:5096/api/todos')
  assert.equal(resolve(f.requests[1].body, ctx).text, '{\n  "title": "from dev"\n}')
  assert.match(resolve('{{$guid}}', ctx).text, /^[0-9a-f-]{36}$/)
  assert.equal(resolve('{{$processEnv HOME_DIR}}', ctx).text, '/home/me')
  assert.equal(resolve(f.requests[2].url, ctx).text, 'http://localhost:5096/api/todos/7?expand=true&x=1')
  assert.equal(resolve('{{create.response.headers.location}}', ctx).text, '/todos/7')
  assert.deepEqual(resolve('{{nope}} and {{host}}', ctx), { text: '{{nope}} and http://localhost:5096', missing: ['nope'] })
  assert.equal(jsonPath({ a: [{ b: 2 }] }, '$.a[0].b'), 2)
})

test('reads the Visual Studio template .http file', () => {
  const f = parseHttpFile('@Demo.Api_HostAddress = http://localhost:5096\r\n\r\nGET {{Demo.Api_HostAddress}}/openapi/v1.json\r\nAccept: application/json\r\n\r\n###\r\n\r\nGET {{Demo.Api_HostAddress}}/weatherforecast/\r\nAccept: application/json\r\n\r\n###\r\n')
  assert.equal(f.requests.length, 2)
  const ctx = { fileVariables: f.variables, env: {}, processEnv: {}, responses: {} }
  assert.equal(resolve(f.requests[0].url, ctx).text, 'http://localhost:5096/openapi/v1.json')
})

test('picks endpoint candidates from packages and judges probe answers', () => {
  const kinds = (pkgs: string[]) => candidates(pkgs).map((c) => c.path)
  assert.deepEqual(kinds(['Swashbuckle.AspNetCore']).slice(0, 3), ['/', '/swagger', '/swagger/v1/swagger.json'])
  assert.ok(kinds(['Scalar.AspNetCore']).includes('/scalar/v1'))
  assert.ok(kinds(['Microsoft.AspNetCore.OpenApi']).includes('/openapi/v1.json'))
  assert.ok(answered('health', 503), 'an unhealthy health endpoint still exists')
  assert.ok(!answered('health', 404))
  assert.ok(!answered('swagger', 404))
  assert.ok(answered('swagger', 301))
  assert.ok(!answered('app', null))
  assert.equal(reachable('http://0.0.0.0:5000'), 'http://localhost:5000')
  assert.equal(reachable('http://[::]:5000/x/'), 'http://localhost:5000/x/')
  assert.equal(reachable('https://+:443'), 'https://localhost:443')
})

// ------------------------------------------------------------------ 6. tests

const TRX = `<?xml version="1.0" encoding="utf-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testId="a" testName="Demo.Tests.CalcTests.Adds(a: 1, b: 2)" duration="00:00:00.0030004" outcome="Passed" />
    <UnitTestResult testId="b" testName="Demo.Tests.CalcTests.Fails" duration="00:00:01.5000000" outcome="Failed">
      <Output>
        <StdOut>log &amp; more</StdOut>
        <ErrorInfo>
          <Message>Assert.Equal() Failure: Values differ&#xD;
Expected: 4&#xD;
Actual:   5</Message>
          <StackTrace>   at Demo.Tests.CalcTests.Fails() in C:\\src\\Demo\\tests\\CalcTests.cs:line 21&#xD;
   at System.Reflection.MethodBaseInvoker.InvokeWithNoArgs(Object obj, BindingFlags invokeAttr)</StackTrace>
        </ErrorInfo>
      </Output>
    </UnitTestResult>
    <UnitTestResult testId="c" testName="Demo.Tests.CalcTests.Later" duration="00:00:00" outcome="NotExecuted" />
  </Results>
  <TestDefinitions>
    <UnitTest name="Demo.Tests.CalcTests.Fails" storage="c:\\src\\demo.tests.dll" id="b" />
  </TestDefinitions>
</TestRun>`

test('reads TRX results with failures, stack locations and skips', () => {
  const results = parseTrx(TRX)
  assert.deepEqual(results.map((r) => [r.name, r.outcome, r.durationMs]), [
    ['Demo.Tests.CalcTests.Adds(a: 1, b: 2)', 'passed', 3],
    ['Demo.Tests.CalcTests.Fails', 'failed', 1500],
    ['Demo.Tests.CalcTests.Later', 'skipped', 0]
  ])
  const failed = results[1]
  assert.match(failed.message ?? '', /^Assert\.Equal\(\) Failure: Values differ\r?\nExpected: 4/)
  assert.deepEqual(failed.location, { file: 'C:\\src\\Demo\\tests\\CalcTests.cs', line: 21 })
  assert.equal(failed.stdout, 'log & more')
  assert.equal(failed.storage, 'c:\\src\\demo.tests.dll')
  assert.equal(parseDuration('01:02:03.5'), 3723500)
})

test('lists tests and builds filters that match them', () => {
  const out = [
    '  Determining projects to restore...',
    'Test run for C:\\x\\Demo.Tests.dll (.NETCoreApp,Version=v11.0)',
    'The following Tests are available:',
    '    Demo.Tests.UnitTest1.Test1',
    '    Demo.Tests.CalculatorTests.Add_ReturnsTheSum(a: 1, b: 2, expected: 3)',
    '',
    'Build succeeded.'
  ].join('\r\n')
  assert.deepEqual(parseListTests(out), ['Demo.Tests.UnitTest1.Test1', 'Demo.Tests.CalculatorTests.Add_ReturnsTheSum(a: 1, b: 2, expected: 3)'])
  assert.deepEqual(splitTestName('A.B.Outer+Inner.Method(x: "a.b")'), {
    namespace: 'A.B',
    className: 'Outer+Inner',
    method: 'Method',
    args: '(x: "a.b")',
    filterName: 'A.B.Outer+Inner.Method'
  })
  assert.equal(filterFor(['A.B.M', 'A.B.M', 'A.C.N']), 'FullyQualifiedName=A.B.M|FullyQualifiedName=A.C.N')
  assert.equal(filterFor(['A.Generic(x)']), 'FullyQualifiedName=A.Generic\\(x\\)')
})

test('merges Cobertura reports, counting each class line once', () => {
  const report = (hits: number) => `<coverage line-rate="0.5"><packages>
    <package name="Demo.Core" line-rate="0.5" branch-rate="0.25">
      <classes><class name="Demo.Core.Calculator" filename="Calculator.cs">
        <methods><method name="Add"><lines><line number="5" hits="${hits}" /></lines></method></methods>
        <lines><line number="5" hits="${hits}" /><line number="9" hits="0" /></lines>
      </class></classes>
    </package></packages></coverage>`
  const merged = mergeCobertura([report(0), report(3)], 1)!
  assert.equal(merged.packages.length, 1)
  assert.deepEqual([merged.packages[0].linesCovered, merged.packages[0].linesValid], [1, 2])
  assert.equal(merged.lineRate, 0.5)
  assert.equal(merged.branchRate, 0.25)
  assert.equal(mergeCobertura([]), null)
})

// ------------------------------------------------------------------ 7. NuGet

test('reads dotnet list package JSON, with outdated and vulnerable listings', () => {
  const ids = ['O:\\Src\\Api\\Api.csproj', 'O:\\Src\\Tests\\Tests.csproj']
  const base = JSON.stringify({
    version: 1,
    projects: [
      { path: 'o:/src/Api/Api.csproj', frameworks: [{ framework: 'net9.0', topLevelPackages: [{ id: 'Serilog', requestedVersion: '3.0.0', resolvedVersion: '3.0.0' }] }, { framework: 'net8.0', topLevelPackages: [{ id: 'Serilog', requestedVersion: '3.0.0', resolvedVersion: '3.0.0' }] }] },
      { path: 'O:/Src/Tests/Tests.csproj' }
    ]
  })
  const { packages } = parsePackageList(`warning: something\n${base}`, ids, true)
  assert.equal(packages.length, 1)
  assert.equal(packages[0].projectId, ids[0])
  assert.deepEqual(packages[0].frameworks, ['net9.0', 'net8.0'])
  const outdated = parsePackageList(JSON.stringify({ projects: [{ path: 'O:/Src/Api/Api.csproj', frameworks: [{ framework: 'net9.0', topLevelPackages: [{ id: 'serilog', resolvedVersion: '3.0.0', latestVersion: '4.1.0' }] }] }] }), ids, true).packages
  const vulnerable = parsePackageList(JSON.stringify({ projects: [{ path: 'O:/Src/Api/Api.csproj', frameworks: [{ framework: 'net9.0', topLevelPackages: [{ id: 'Serilog', resolvedVersion: '3.0.0', vulnerabilities: [{ severity: 'High', advisoryurl: 'https://x' }] }] }] }] }), ids, true).packages
  const merged = mergePackageInfo(mergePackageInfo(packages, outdated, 'outdated'), vulnerable, 'vulnerable')
  assert.equal(merged[0].latest, '4.1.0')
  assert.deepEqual(merged[0].vulnerabilities, [{ severity: 'High', advisoryUrl: 'https://x' }])
  assert.match(parsePackageList('error: not json', ids, true).problems[0], /not json/)
})

test('edits Directory.Packages.props in place', () => {
  const props = `<Project>\n  <PropertyGroup>\n    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>\n  </PropertyGroup>\n  <ItemGroup>\n    <PackageVersion Include="Serilog" Version="3.0.0" />\n    <PackageVersion Include="xunit" Version="2.9.0" />\n  </ItemGroup>\n</Project>\n`
  assert.ok(isCentrallyManaged(props))
  assert.deepEqual(parseCentralVersions(props), { Serilog: '3.0.0', xunit: '2.9.0' })
  const updated = setCentralVersion(props, 'serilog', '4.1.0')
  assert.deepEqual(parseCentralVersions(updated), { Serilog: '4.1.0', xunit: '2.9.0' })
  const added = setCentralVersion(props, 'Polly', '8.5.0')
  assert.match(added, /    <PackageVersion Include="xunit" Version="2.9.0" \/>\n    <PackageVersion Include="Polly" Version="8.5.0" \/>\n  <\/ItemGroup>/)
  const fresh = setCentralVersion('<Project>\n</Project>\n', 'Polly', '8.5.0')
  assert.deepEqual(parseCentralVersions(fresh), { Polly: '8.5.0' })
})

test('orders NuGet versions', () => {
  const sorted = ['1.10.0', '1.2.0', '1.2.0-beta.2', '1.2.0-beta.10', '2.0.0-rc.1', '1.2'].sort(compareVersions)
  assert.deepEqual(sorted, ['1.2.0-beta.2', '1.2.0-beta.10', '1.2.0', '1.2', '1.10.0', '2.0.0-rc.1'].sort(compareVersions))
  assert.ok(compareVersions('1.2.0', '1.2.0-beta.10') > 0)
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0)
  assert.ok(compareVersions('2.0.0-rc.1', '1.10.0') > 0)
})

test('reads and merges NuGet.Config package sources', () => {
  const user = parseNugetConfig(`<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />
    <add key="Old Feed" value="https://old.example/v3/index.json" />
  </packageSources>
  <packageSourceCredentials>
    <Old_x0020_Feed>
      <add key="Username" value="me" />
      <add key="Password" value="AQAAANCMnd8=" />
    </Old_x0020_Feed>
  </packageSourceCredentials>
</configuration>`)
  assert.equal(user.sources.length, 2)
  assert.deepEqual(user.credentials['Old Feed'], { username: 'me', clearText: null, encrypted: 'AQAAANCMnd8=' })
  const workspace = parseNugetConfig(`<configuration>
  <packageSources>
    <!-- <add key="commented" value="https://x" /> -->
    <add key="Contoso" value="https://pkgs.example/contoso/v3/index.json" />
    <add key="local" value="./packages" />
  </packageSources>
  <disabledPackageSources>
    <add key="Old Feed" value="true" />
  </disabledPackageSources>
</configuration>`)
  const merged = mergeConfigs([
    { file: 'ws', parsed: workspace },
    { file: 'user', parsed: user }
  ])
  assert.deepEqual(merged.map((s) => [s.name, s.file, s.enabled]), [
    ['nuget.org', 'user', true],
    ['Old Feed', 'user', false],
    ['Contoso', 'ws', true],
    ['local', 'ws', true]
  ])
  assert.equal(merged[1].credential?.username, 'me')
  // <clear /> in a closer config drops what the configs further away define.
  const cleared = parseNugetConfig('<configuration><packageSources><clear /><add key="Only" value="https://only/v3/index.json" /></packageSources></configuration>')
  assert.deepEqual(mergeConfigs([{ file: 'ws', parsed: cleared }, { file: 'user', parsed: user }]).map((s) => s.name), ['Only'])
  assert.deepEqual(parseNupkgName('Contoso.Core.2.1.0-beta.1.nupkg'), { id: 'Contoso.Core', version: '2.1.0-beta.1' })
  assert.deepEqual(parseNupkgName('Foo.2.Bar.1.0.0.nupkg'), { id: 'Foo.2.Bar', version: '1.0.0' })
  assert.equal(parseNupkgName('Foo.1.0.0.symbols.nupkg'), null)
})

test('disables and enables a package source in place', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <add key="A" value="https://a/v3/index.json" />\n  </packageSources>\n</configuration>\n`
  const off = setSourceDisabled(xml, 'A', true)
  assert.match(off, /  <\/packageSources>\n  <disabledPackageSources>\n    <add key="A" value="true" \/>\n  <\/disabledPackageSources>\n<\/configuration>/)
  assert.deepEqual(parseNugetConfig(off).disabled, [{ name: 'A', disabled: true }])
  const offB = setSourceDisabled(off, 'B', true)
  assert.deepEqual(parseNugetConfig(offB).disabled.map((d) => d?.name), ['A', 'B'])
  const on = setSourceDisabled(offB, 'a', false)
  assert.deepEqual(parseNugetConfig(on).disabled.map((d) => d?.name), ['B'])
  assert.match(on, /<disabledPackageSources>\n    <add key="B" value="true" \/>\n  <\/disabledPackageSources>/)
  assert.equal(setSourceDisabled(xml, 'A', false), xml)
})

// ------------------------------------------------------------------ 8. EF Core

test('reads dotnet ef JSON output and errors', () => {
  const migrations = [
    'info:    Build started...',
    'info:    Build succeeded.',
    'data:    [',
    'data:      {',
    'data:        "id": "20250101120000_Init",',
    'data:        "name": "Init",',
    'data:        "safeName": "Init",',
    'data:        "applied": true',
    'data:      },',
    'data:      { "id": "20250102120000_AddTodos", "name": "AddTodos", "applied": false }',
    'data:    ]'
  ].join('\n')
  assert.deepEqual(parseMigrations(migrations), [
    { id: '20250101120000_Init', name: 'Init', applied: true },
    { id: '20250102120000_AddTodos', name: 'AddTodos', applied: false }
  ])
  assert.deepEqual(parseMigrations('data: [{"id":"1_A","name":"A","applied":null}]'), [{ id: '1_A', name: 'A', applied: null }])
  assert.deepEqual(parseContexts('data: [{"fullName":"Demo.Data.AppDb","safeName":"AppDb","name":"AppDb"}]'), [{ name: 'AppDb', fullName: 'Demo.Data.AppDb' }])
  assert.equal(parseMigrations('info: nothing'), null)
  const failed = 'info:    Build started...\nerror:   Unable to create a DbContext of type AppDb.\n   at Something.Else()\n'
  assert.match(efError(failed), /^Unable to create a DbContext of type AppDb\.\n {3}at Something/)
  assert.equal(splitEfOutput(failed).info.length, 1)
  // Build warnings relayed as error: lines do not hide the real error.
  const noisy = 'error:   C:\\x\\App.csproj : warning NU1903: Package X has a known vulnerability\ninfo:       at Foo.Bar()\nerror:   Generating idempotent scripts for migrations is not currently supported for SQLite.\n'
  assert.equal(efError(noisy), 'Generating idempotent scripts for migrations is not currently supported for SQLite.')
  assert.equal(splitEfOutput(noisy).warnings.length, 1)
  assert.equal(parseEfVersion('\nEntity Framework Core .NET Command-line Tools\n9.0.1\n'), '9.0.1')
  assert.equal(parseEfVersion('Could not execute because the specified command or file was not found.'), null)
  assert.ok(validMigrationName('AddTodos_2'))
  assert.ok(!validMigrationName('2Add'))
  assert.ok(!validMigrationName('Add Todos'))
})

// ------------------------------------------------------------------ 9. environment and configuration

test('reads SDK and runtime listings, global.json and dev-certs output', () => {
  assert.deepEqual(parseListSdks('10.0.404 [C:\\Program Files\\dotnet\\sdk]\r\n11.0.100 [C:\\Program Files\\dotnet\\sdk]\r\n'), [
    { version: '10.0.404', path: 'C:\\Program Files\\dotnet\\sdk' },
    { version: '11.0.100', path: 'C:\\Program Files\\dotnet\\sdk' }
  ])
  assert.deepEqual(parseListRuntimes('Microsoft.NETCore.App 10.0.15 [C:\\dotnet\\shared\\Microsoft.NETCore.App]'), [
    { name: 'Microsoft.NETCore.App', version: '10.0.15', path: 'C:\\dotnet\\shared\\Microsoft.NETCore.App' }
  ])
  assert.deepEqual(parseGlobalJson('{ // pinned\n "sdk": { "version": "9.0.100", "rollForward": "latestFeature", }, }'), {
    sdkVersion: '9.0.100',
    rollForward: 'latestFeature',
    allowPrerelease: null
  })
  assert.deepEqual(JSON.parse(updateGlobalJson('{"sdk":{"version":"8.0.100"},"msbuild-sdks":{"X":"1"}}', '9.0.100', 'latestPatch')!), {
    sdk: { version: '9.0.100', rollForward: 'latestPatch' },
    'msbuild-sdks': { X: '1' }
  })
  assert.equal(updateGlobalJson('{"sdk":{"version":"8.0.100"}}', null), null)
  assert.deepEqual(JSON.parse(updateGlobalJson(null, '10.0.100')!), { sdk: { version: '10.0.100' } })
  assert.equal(devCertState(0, 'A trusted certificate was found: 6676 - CN=localhost').state, 'trusted')
  assert.equal(devCertState(6, 'No valid certificate found.').state, 'missing')
  assert.equal(devCertState(7, 'The following certificates were found, but none of them is trusted: 1 certificate\n').state, 'untrusted')
})

test('rewrites one launch profile’s environment variables', () => {
  const text = '\uFEFF{\r\n  // comment\r\n  "profiles": {\r\n    "http": { "commandName": "Project", "environmentVariables": { "A": "1" } },\r\n    "other": { "commandName": "Project" }\r\n  }\r\n}\r\n'
  const next = setProfileEnvironment(text, 'http', { ASPNETCORE_ENVIRONMENT: 'Staging', ' ': 'dropped' })
  assert.ok(next.startsWith('\uFEFF{\r\n'))
  const json = JSON.parse(next.slice(1))
  assert.deepEqual(json.profiles.http.environmentVariables, { ASPNETCORE_ENVIRONMENT: 'Staging' })
  assert.deepEqual(Object.keys(json.profiles), ['http', 'other'])
  const cleared = JSON.parse(setProfileEnvironment(text, 'http', {}).slice(1))
  assert.equal(cleared.profiles.http.environmentVariables, undefined)
  assert.throws(() => setProfileEnvironment(text, 'nope', {}), /No launch profile/)
})

test('flattens user secrets as dotnet user-secrets list does', () => {
  assert.deepEqual(flattenSecrets({ ConnectionStrings: { Default: 'x' }, 'Api:Key': 'k', List: ['a', 'b'], N: 3 }), {
    'ConnectionStrings:Default': 'x',
    'Api:Key': 'k',
    'List:0': 'a',
    'List:1': 'b',
    N: '3'
  })
  assert.equal(parseUserSecretsId('<Project><PropertyGroup><UserSecretsId> abc-123 </UserSecretsId></PropertyGroup></Project>'), 'abc-123')
  assert.equal(parseUserSecretsId('<Project/>'), null)
})
