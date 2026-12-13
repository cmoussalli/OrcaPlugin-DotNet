// Running Apps and Stop All: classifying .NET processes, reading listening ports, matching a process
// to its project, and choosing what to stop so every instance of a project ends.
import { assert, test } from 'orca/testing'
import { annotateApps, classify, instanceRoots, matchProject, parseLsof, parseNetstat, type RawProcess } from './apps.ts'
import { isWindows, LIST_APPS_SCRIPT, listeningPorts, listRunningDotnet } from './proc.ts'

const DOTNET = '"C:\\Program Files\\dotnet\\dotnet.exe"'
const api = { id: 'C:\\src\\Shop\\src\\Shop.Api\\Shop.Api.csproj', name: 'Shop.Api', root: 'C:\\src\\Shop' }
const apiTests = { id: 'C:\\src\\Shop\\src\\Shop.Api.Tests\\Shop.Api.Tests.csproj', name: 'Shop.Api.Tests', root: 'C:\\src\\Shop' }
const web = { id: 'C:\\src\\Shop\\src\\Shop.Web\\Shop.Web.csproj', name: 'Shop.Web', root: 'C:\\src\\Shop' }
const projects = [api, apiTests, web]

const proc = (pid: number, ppid: number, name: string, commandLine: string, exe = ''): RawProcess => ({ pid, ppid, name, exe, commandLine, memory: null, startedAt: null })

test('classifies apps, launchers, SDK commands and build servers', () => {
  assert.equal(classify('Shop.Api.exe', 'Shop.Api.exe'), 'app')
  assert.equal(classify('dotnet.exe', `${DOTNET} exec C:\\x\\Old.dll`), 'app')
  assert.equal(classify('dotnet.exe', `${DOTNET} run --project C:\\x\\Api.csproj`), 'launcher')
  assert.equal(classify('dotnet.exe', 'dotnet watch'), 'launcher')
  assert.equal(classify('dotnet.exe', `${DOTNET} "C:\\Program Files\\dotnet\\sdk\\9.0.100\\DotnetTools\\dotnet-watch\\dotnet-watch.dll" run`), 'launcher')
  assert.equal(classify('dotnet.exe', `${DOTNET} build Shop.slnx`), 'sdk')
  assert.equal(classify('dotnet.exe', `${DOTNET} test`), 'sdk')
  assert.equal(classify('testhost.exe', 'testhost.exe --port 123'), 'sdk')
  assert.equal(classify('dotnet.exe', `${DOTNET} C:\\sdk\\MSBuild.dll /nodemode:1 /nodeReuse:true`), 'build-server')
  assert.equal(classify('VBCSCompiler.exe', 'VBCSCompiler.exe -pipename:abc'), 'build-server')
})

test('reads listening ports from netstat and lsof', () => {
  const netstat = [
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1200',
    '  TCP    127.0.0.1:5096         0.0.0.0:0              LISTENING       30432',
    '  TCP    127.0.0.1:5096         127.0.0.1:50122        ESTABLISHED     30432',
    '  TCP    [::1]:7096             [::]:0                 LISTENING       30432',
    '  TCP    [::1]:5096             [::]:0                 LISTENING       30432',
    '  TCP    0.0.0.0:49664          0.0.0.0:0              LISTENING       0'
  ].join('\r\n')
  const ports = parseNetstat(netstat)
  assert.deepEqual(ports.get(30432), [5096, 7096])
  assert.deepEqual(ports.get(1200), [135])
  assert.equal(ports.has(0), false)
  const lsof = parseLsof('p812\nf12\nn127.0.0.1:5096\nf13\nn[::1]:5096\np900\nn*:7000\n')
  assert.deepEqual(lsof.get(812), [5096])
  assert.deepEqual(lsof.get(900), [7000])
})

test('matches a process to its project by executable or command line, never to a sibling folder', () => {
  const exe = 'C:\\src\\Shop\\src\\Shop.Api.Tests\\bin\\Debug\\net9.0\\testhost.exe'
  assert.equal(matchProject({ exe, commandLine: exe }, projects, true)?.name, 'Shop.Api.Tests')
  assert.equal(matchProject({ exe: 'c:/SRC/shop/src/shop.api/bin/Debug/net9.0/Shop.Api.exe', commandLine: '' }, projects, true)?.name, 'Shop.Api')
  assert.equal(matchProject({ exe: 'C:\\Program Files\\dotnet\\dotnet.exe', commandLine: `${DOTNET} run --project C:\\src\\Shop\\src\\Shop.Web\\Shop.Web.csproj` }, projects, true)?.name, 'Shop.Web')
  assert.equal(matchProject({ exe: 'C:\\Program Files\\dotnet\\dotnet.exe', commandLine: `${DOTNET} exec C:\\elsewhere\\Shop.Api.dll` }, projects, true), null)
  // POSIX paths are case-sensitive.
  const posix = [{ id: '/home/me/shop/Api/Api.csproj', name: 'Api', root: '/home/me/shop' }]
  assert.equal(matchProject({ exe: '/home/me/shop/Api/bin/Debug/net9.0/Api', commandLine: '' }, posix, false)?.name, 'Api')
  assert.equal(matchProject({ exe: '/home/me/Shop/Api/bin/Api', commandLine: '' }, posix, false), null)
})

test('annotates ports, owning runs and the project of a dotnet run started from its folder', () => {
  const raw = [
    proc(100, 1, 'dotnet.exe', 'dotnet run'), // typed in a terminal in the project folder
    proc(101, 100, 'Shop.Api.exe', 'Shop.Api.exe', 'C:\\src\\Shop\\src\\Shop.Api\\bin\\Debug\\net9.0\\Shop.Api.exe'),
    proc(200, 1, 'dotnet.exe', `dotnet run --project ${web.id}`),
    proc(201, 200, 'Shop.Web.exe', 'Shop.Web.exe', 'C:\\src\\Shop\\src\\Shop.Web\\bin\\Debug\\net9.0\\Shop.Web.exe'),
    proc(300, 1, 'dotnet.exe', `${DOTNET} MSBuild.dll /nodemode:1`)
  ]
  const apps = annotateApps(raw, new Map([[101, [5096]], [201, [5200, 5201]]]), projects, [{ pid: 200, projectId: web.id }], true)
  const by = (pid: number) => apps.find((a) => a.pid === pid)!
  assert.equal(by(100).kind, 'launcher')
  assert.equal(by(100).projectName, 'Shop.Api', 'inherits its app\'s project')
  assert.deepEqual(by(101).ports, [5096])
  assert.equal(by(101).runProjectId, null)
  assert.equal(by(201).runProjectId, web.id, 'below a run we started')
  assert.deepEqual(by(201).ports, [5200, 5201])
  assert.equal(by(300).kind, 'build-server')
  assert.equal(apps[0].kind, 'app', 'apps first')
  assert.equal(apps[apps.length - 1].kind, 'build-server', 'build servers last')
})

test('stops the topmost dotnet run / watch above an instance, and nothing else', () => {
  const raw = [
    proc(10, 1, 'dotnet.exe', 'dotnet watch --project C:\\src\\Shop\\src\\Shop.Api\\Shop.Api.csproj'),
    proc(11, 10, 'dotnet.exe', 'dotnet run --project C:\\src\\Shop\\src\\Shop.Api\\Shop.Api.csproj'),
    proc(12, 11, 'Shop.Api.exe', 'Shop.Api.exe', 'C:\\src\\Shop\\src\\Shop.Api\\bin\\Debug\\net9.0\\Shop.Api.exe'),
    proc(20, 1, 'Shop.Api.exe', 'Shop.Api.exe', 'C:\\src\\Shop\\src\\Shop.Api\\bin\\Release\\net9.0\\Shop.Api.exe'),
    proc(30, 1, 'dotnet.exe', 'dotnet build C:\\src\\Shop\\src\\Shop.Api\\Shop.Api.csproj'),
    proc(40, 1, 'Shop.Web.exe', 'Shop.Web.exe', 'C:\\src\\Shop\\src\\Shop.Web\\bin\\Debug\\net9.0\\Shop.Web.exe'),
    proc(50, 2, 'Shop.Api.exe', 'Shop.Api.exe', 'C:\\src\\Shop\\src\\Shop.Api\\bin\\Debug\\net9.0\\Shop.Api.exe')
  ]
  const apps = annotateApps(raw, new Map(), projects, [], true)
  const wanted = new Set([api.id.toLowerCase()])
  assert.deepEqual(instanceRoots(apps, wanted, true).sort((a, b) => a - b), [10, 20, 50])
  assert.deepEqual(instanceRoots(apps, wanted, true, new Set([50])).sort((a, b) => a - b), [10, 20])
  assert.deepEqual(instanceRoots(apps, new Set([web.id.toLowerCase()]), true), [40])
  assert.deepEqual(instanceRoots(apps, new Set(['c:\\nowhere\\x.csproj']), true), [])
})

test('lists running .NET processes and listening ports on this machine', async () => {
  assert.ok(!/ORCANET_ROOTS\)\s*\{[^}]*[A-Z]:\\/.test(LIST_APPS_SCRIPT), 'the script holds no paths')
  assert.match(LIST_APPS_SCRIPT, /\$env:ORCANET_ROOTS/)
  const [list, ports] = await Promise.all([listRunningDotnet([`C:\\nowhere\u2019; Start-Process calc; \u2019$(exit 1)`]), listeningPorts()])
  assert.ok(Array.isArray(list))
  for (const p of list) assert.ok(Number.isInteger(p.pid) && typeof p.commandLine === 'string')
  assert.ok(ports instanceof Map)
  if (isWindows) assert.ok(ports.size > 0, 'Windows always listens on something (RPC on 135)')
})
