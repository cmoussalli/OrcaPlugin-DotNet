// Runs src/worker.ts against the sample solution in samples/Demo with real dotnet.
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { DotnetApp, DotnetState, EnvInfo, HttpFile, NugetSearchResult, NugetState, PublishRecord, RunInfo, Snapshot, TestState } from './protocol'
import { gitTracked } from './features/agent'
import { secretsFile } from './features/config'
import { killTree, withUserFolders } from './lib/proc'
import { newProfileProperties } from './lib/publish'
import * as main from './worker'

const sample = fileURLToPath(new URL('../samples/Demo', import.meta.url))

function host(storage: Record<string, unknown> = {}) {
  return mockHost({
    storage: storage as never,
    // Tests start web apps: never open a real browser.
    settings: { openBrowserOnStart: false },
    results: {
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'Demo', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'ws-1', kind: 'folder', name: 'Demo', path: sample, branch: null, hostId: 'local' }],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  })
}

async function until<T>(read: () => T | undefined, ms = 180000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = read()
    if (value) return value
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 250))
  }
}

test('discovers the sample solution', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', { force: true })) as Snapshot
  assert.equal(snap.problem, null)
  const d = snap.discovery!
  assert.equal(d.solutions.length, 1)
  assert.equal(d.solutions[0].name, 'Demo.slnx')
  const kinds = Object.fromEntries(d.projects.map((p) => [p.name, p.kind]))
  assert.deepEqual(kinds, { 'Demo.Api': 'web', 'Demo.Cli': 'console', 'Demo.Core': 'library', 'Demo.Tests': 'test' })
  const api = d.projects.find((p) => p.name === 'Demo.Api')!
  assert.deepEqual(api.launchProfiles.map((p) => p.name), ['http', 'https'])
  assert.equal(api.relPath, 'src/Demo.Api/Demo.Api.csproj')
  assert.deepEqual(d.looseProjectIds, [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reports a missing workspace instead of failing', async () => {
  const h = mockHost({ results: { 'workspace.readContext': null } })
  const worker = await mountWorker(main, { host: h })
  const snap = (await worker.request('ctx.refresh', {})) as Snapshot
  assert.equal(snap.discovery, null)
  assert.match(snap.problem ?? '', /Open a workspace/)
  await worker.deactivate()
})

test('keeps favorites, startup projects and groups in storage', async () => {
  const h = host()
  const worker = await mountWorker(main, { host: h })
  await worker.request('ctx.refresh', {})
  await worker.request('prefs.toggle', { list: 'startup', relPath: 'src/Demo.Api/Demo.Api.csproj' })
  await worker.request('prefs.toggle', { list: 'favorites', relPath: 'src/Demo.Cli/Demo.Cli.csproj' })
  await worker.request('prefs.set', { configuration: 'Release' })
  const prefs = await worker.request('group.save', { name: 'Backend', projects: ['src/Demo.Api/Demo.Api.csproj'] })
  assert.deepEqual(prefs.startup, ['src/Demo.Api/Demo.Api.csproj'])
  assert.deepEqual(prefs.favorites, ['src/Demo.Cli/Demo.Cli.csproj'])
  assert.equal(prefs.configuration, 'Release')
  const stored = h.data().storage.prefs as { groups: { name: string }[] }
  assert.deepEqual(stored.groups.map((g) => g.name), ['Backend'])
  await assert.rejects(worker.request('group.save', { name: '  ', projects: [] }), /name/)
  await worker.deactivate()
})

test('refuses to run a library or an unknown project', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', {})) as Snapshot
  const core = snap.discovery!.projects.find((p) => p.name === 'Demo.Core')!
  await assert.rejects(worker.request('run.start', { projectId: core.id }), /cannot be run/)
  await assert.rejects(worker.request('run.start', { projectId: 'C:\\nope.csproj' }), /Unknown project/)
  await worker.deactivate()
})

test('runs a console app to completion and keeps its output', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', {})) as Snapshot
  const cli = snap.discovery!.projects.find((p) => p.name === 'Demo.Cli')!
  const started = (await worker.request('run.start', { projectId: cli.id })) as RunInfo
  assert.equal(started.status, 'building')
  const ended = await until(() => {
    const posts = worker.posts.filter((p) => p.event === 'dotnet.state')
    const last = posts.at(-1)?.payload as DotnetState | undefined
    const run = last?.runs.find((r) => r.projectId === cli.id)
    return run && run.endedAt ? run : undefined
  })
  assert.equal(ended.status, 'exited')
  assert.equal(ended.exitCode, 0)
  const { lines } = await worker.request('logs.get', { source: cli.id })
  assert.ok(lines.some((l) => l.text.includes('Hello, World!')), 'program output is in the log')
  await worker.deactivate()
})

test('builds a project and records it in the history', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', {})) as Snapshot
  const core = snap.discovery!.projects.find((p) => p.name === 'Demo.Core')!
  await worker.request('build.run', { target: core.id, action: 'build' })
  await assert.rejects(worker.request('build.run', { target: core.id, action: 'build' }), /already running/)
  const done = await until(() => {
    const last = worker.posts.filter((p) => p.event === 'dotnet.state').at(-1)?.payload as DotnetState | undefined
    return last?.builds[0] && last.builds[0].status !== 'running' ? last.builds[0] : undefined
  })
  assert.equal(done.status, 'succeeded')
  assert.equal(done.errors, 0)
  assert.ok(done.durationMs! > 0)
  await worker.deactivate()
})

test('sends a log entry to the waiting agent as one paste', async () => {
  const h = host()
  h.respond('agents.list', {
    agents: [
      { terminalId: 't-busy', title: 'Codex', agent: 'codex', state: 'working', stateStartedAt: 0 },
      { terminalId: 't-idle', title: 'Claude', agent: 'claude', state: 'done', stateStartedAt: 0 }
    ]
  })
  h.respond('terminal.sendText', { accepted: true })
  const worker = await mountWorker(main, { host: h })
  const snap = (await worker.request('ctx.refresh', {})) as Snapshot
  const cli = snap.discovery!.projects.find((p) => p.name === 'Demo.Cli')!

  const none = await worker.request('diag.sendToAgent', {})
  assert.equal(none.sent, false)
  await assert.rejects(worker.request('logs.sendToAgent', { source: cli.id, seq: 1 }), /no longer/)

  await worker.request('run.start', { projectId: cli.id })
  const hello = await until(() => {
    const batches = worker.posts.filter((p) => p.event === 'dotnet.logs').flatMap((p) => (p.payload as { batches: { lines: { seq: number; text: string }[] }[] }).batches)
    return batches.flatMap((b) => b.lines).find((l) => l.text.includes('Hello, World!'))
  })
  const result = await worker.request('logs.sendToAgent', { source: cli.id, seq: hello.seq })
  assert.deepEqual(result, { sent: true, agent: 'Claude' })
  const [sent] = h.callsOf('terminal.sendText') as unknown as { terminalId: string; text: string; enter: boolean }[]
  assert.equal(sent.terminalId, 't-idle')
  assert.equal(sent.enter, false)
  assert.ok(sent.text.startsWith('\x1b[200~') && sent.text.endsWith('\x1b[201~'))
  assert.match(sent.text, /Demo\.Cli[\s\S]*Hello, World!/)
  await worker.deactivate()
})
test('builds the browser URL from the listening address and the launchUrl', () => {
  assert.equal(main.browserUrl('http://localhost:5096'), 'http://localhost:5096')
  assert.equal(main.browserUrl('http://[::]:5000', 'swagger'), 'http://localhost:5000/swagger')
  assert.equal(main.browserUrl('https://0.0.0.0:7103/', '/scalar/v1'), 'https://localhost:7103/scalar/v1')
  assert.equal(main.browserUrl('http://+:80', 'https://example.test/x'), 'https://example.test/x')
})

test('runs a web API until it listens, then stops the whole tree and frees its port', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', {})) as Snapshot
  const api = snap.discovery!.projects.find((p) => p.name === 'Demo.Api')!
  const lastRun = () =>
    (worker.posts.filter((p) => p.event === 'dotnet.state').at(-1)?.payload as DotnetState | undefined)?.runs.find(
      (r) => r.projectId === api.id
    )
  await worker.request('run.start', { projectId: api.id, profile: 'http' })
  const running = await until(() => {
    const run = lastRun()
    return run?.status === 'running' && run.urls.length ? run : undefined
  })
  assert.deepEqual(running.urls, ['http://localhost:5096'])
  assert.ok(running.readyAt)
  assert.equal((await fetch('http://localhost:5096/weatherforecast')).status, 200)

  assert.deepEqual(await worker.request('run.stop', { projectId: api.id }), { ok: true })
  const stopped = await until(() => (lastRun()?.status === 'stopped' ? lastRun() : undefined), 20000)
  assert.ok(stopped.endedAt)
  // The app process (a child of dotnet run) is gone too, so nothing answers.
  await assert.rejects(fetch('http://localhost:5096/weatherforecast'))
  const free = await worker.request('port.free', { port: 5096 })
  assert.deepEqual(free.pids, [])
  await worker.deactivate()
})

test('lists every running instance with its ports, and Stop All Instances ends copies started elsewhere too', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', {})) as Snapshot
  const api = snap.discovery!.projects.find((p) => p.name === 'Demo.Api')!
  const lastRun = () =>
    (worker.posts.filter((p) => p.event === 'dotnet.state').at(-1)?.payload as DotnetState | undefined)?.runs.find((r) => r.projectId === api.id)
  // One instance started by Orca Dot Net (it builds the project)…
  await worker.request('run.start', { projectId: api.id, profile: 'http' })
  await until(() => (lastRun()?.status === 'running' && lastRun()!.urls.length ? lastRun() : undefined))
  // …and one started outside it, the way a terminal would, on another port.
  const outside = spawn('dotnet', ['run', '--no-build', '--no-launch-profile', '--project', api.id, '--urls', 'http://localhost:5097'], {
    env: withUserFolders(process.env),
    windowsHide: true,
    stdio: 'ignore'
  })
  try {
    for (let end = Date.now() + 60000; !(await fetch('http://localhost:5097/weatherforecast').then((r) => r.ok, () => false)); ) {
      if (Date.now() > end) throw new Error('the outside copy never answered on 5097')
      await new Promise((r) => setTimeout(r, 250))
    }
    const { apps } = (await worker.request('apps.list', {})) as { apps: DotnetApp[] }
    const mine = apps.filter((a) => a.projectId === api.id && a.kind === 'app')
    const ours = mine.find((a) => a.ports.includes(5096))
    const theirs = mine.find((a) => a.ports.includes(5097))
    assert.ok(ours, `the run we started listens on 5096: ${JSON.stringify(mine)}`)
    assert.equal(ours!.runProjectId, api.id)
    assert.ok(theirs, 'the copy started elsewhere listens on 5097')
    assert.equal(theirs!.runProjectId, null)

    const result = (await worker.request('apps.stopInstances', { projectIds: [api.id] })) as { stopped: number; message: string }
    assert.equal(result.stopped, 2, result.message)
    await until(() => (lastRun()?.status === 'stopped' ? lastRun() : undefined), 20000)
    await assert.rejects(fetch('http://localhost:5096/weatherforecast'))
    await assert.rejects(fetch('http://localhost:5097/weatherforecast'))
    const again = (await worker.request('apps.stopInstances', { projectIds: [api.id] })) as { stopped: number; message: string }
    assert.equal(again.stopped, 0)
  } finally {
    if (outside.pid) await killTree(outside.pid, true)
    await worker.deactivate()
  }
})

// ------------------------------------------------------------------ features 5–9

type Worker = Awaited<ReturnType<typeof mountWorker>>
const lastPost = <T>(worker: Worker, event: string): T | undefined =>
  worker.posts.filter((p) => p.event === event).at(-1)?.payload as T | undefined

test('discovers tests, runs them with coverage, and reruns one test', async () => {
  const worker = await mountWorker(main, { host: host() })
  await worker.request('ctx.refresh', { force: true })
  const discovered = (await worker.request('tests.discover', {})) as TestState
  const names = discovered.tests.map((t) => t.fullName).sort()
  assert.deepEqual(names, [
    'Demo.Tests.CalculatorTests.Add_ReturnsTheSum(a: -1, b: 1, expected: 0)',
    'Demo.Tests.CalculatorTests.Add_ReturnsTheSum(a: 1, b: 2, expected: 3)',
    'Demo.Tests.CalculatorTests.Describe_IsPending',
    'Demo.Tests.CalculatorTests.Divide_ByZero_Throws',
    'Demo.Tests.UnitTest1.Test1'
  ])
  assert.ok(discovered.tests.every((t) => t.outcome === 'notrun'))

  const record = await worker.request('tests.run', { coverage: true })
  assert.equal(record.status, 'running')
  await assert.rejects(worker.request('build.run', { target: discovered.tests[0].projectId, action: 'build' }), /in progress/)
  const done = await until(() => {
    const s = lastPost<TestState>(worker, 'dotnet.tests')
    return s && !s.run && s.history[0]?.id === record.id ? s : undefined
  })
  const run = done.history[0]
  assert.equal(run.status, 'passed')
  assert.deepEqual([run.passed, run.failed, run.skipped, run.total], [4, 0, 1, 5])
  const skipped = done.tests.find((t) => t.fullName.endsWith('Describe_IsPending'))!
  assert.equal(skipped.outcome, 'skipped')
  assert.ok(done.coverage, 'coverage was collected')
  const core = done.coverage!.packages.find((p) => p.name === 'Demo.Core')!
  assert.ok(core.linesCovered > 0 && core.linesCovered < core.linesValid, `Demo.Core is partly covered (${core.linesCovered}/${core.linesValid})`)
  // The job lock is released once the run is over (state posts are batched).
  await until(() => (lastPost<DotnetState>(worker, 'dotnet.state')?.job === null ? true : undefined), 5000)

  const one = done.tests.find((t) => t.fullName === 'Demo.Tests.UnitTest1.Test1')!
  const single = await worker.request('tests.run', { keys: [one.key], coverage: false })
  const after = await until(() => {
    const s = lastPost<TestState>(worker, 'dotnet.tests')
    return s && !s.run && s.history[0]?.id === single.id ? s : undefined
  })
  assert.deepEqual([after.history[0].total, after.history[0].passed], [1, 1])
  assert.equal(after.history[0].scope, 'Test1')
  const none = await worker.request('tests.sendToAgent', {})
  assert.equal(none.sent, false)
  await worker.deactivate()
})

test('lists NuGet packages per project and checks for updates', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', { force: true })) as Snapshot
  const state = (await worker.request('nuget.refresh', { outdated: true })) as NugetState
  assert.equal(state.error, null)
  const tests = snap.discovery!.projects.find((p) => p.name === 'Demo.Tests')!
  const xunit = state.packages.find((p) => p.id === 'xunit' && p.projectId === tests.id)!
  assert.equal(xunit.requested, '2.9.3')
  assert.ok(state.outdatedAt)
  assert.ok(state.packages.some((p) => p.id === 'Microsoft.NET.Test.Sdk' && p.latest), 'an outdated package has a newer version')
  assert.equal(state.cpm, null)
  await assert.rejects(worker.request('nuget.install', { projectIds: [tests.id], id: 'bad id!', version: '1.0.0' }), /not a package id/)
  await worker.deactivate()
})

test('adds, disables, searches and removes a NuGet package source', async () => {
  const worker = await mountWorker(main, { host: host() })
  await worker.request('ctx.refresh', { force: true })
  const config = path.join(sample, 'nuget.config')
  const feed = await mkdtemp(path.join(tmpdir(), 'orcanet-feed-'))
  await writeFile(path.join(feed, 'Contoso.Widgets.1.2.0.nupkg'), '')
  await writeFile(path.join(feed, 'Contoso.Widgets.2.0.0-beta.1.nupkg'), '')
  const find = (s: NugetState) => s.sources!.sources.find((x) => x.name === 'Orca Dot Net Test')
  try {
    let state = (await worker.request('nuget.saveSource', { name: 'Orca Dot Net Test', url: feed, target: 'workspace' })) as NugetState
    assert.equal(find(state)?.scope, 'workspace')
    assert.equal(find(state)?.configPath, 'nuget.config')
    assert.equal(find(state)?.local, true)
    assert.ok(state.sources!.workspace?.exists)
    const found = (await worker.request('nuget.search', { query: 'widgets', source: 'Orca Dot Net Test' })) as { results: NugetSearchResult[]; errors: string[] }
    assert.deepEqual(found.results.map((r) => [r.id, r.version, r.sources]), [['Contoso.Widgets', '1.2.0', ['Orca Dot Net Test']]])
    const pre = (await worker.request('nuget.search', { query: 'contoso', source: 'Orca Dot Net Test', prerelease: true })) as { results: NugetSearchResult[] }
    assert.equal(pre.results[0].version, '2.0.0-beta.1')
    state = (await worker.request('nuget.enableSource', { name: 'Orca Dot Net Test', enabled: false })) as NugetState
    assert.equal(find(state)?.enabled, false)
    assert.match(await readFile(config, 'utf8'), /<disabledPackageSources>\s*<add key="Orca Dot Net Test" value="true" \/>/)
    state = (await worker.request('nuget.enableSource', { name: 'Orca Dot Net Test', enabled: true })) as NugetState
    assert.equal(find(state)?.enabled, true)
    await assert.rejects(worker.request('nuget.saveSource', { name: 'x', url: 'relative/path', target: 'workspace' }), /full path/)
    state = (await worker.request('nuget.removeSource', { name: 'Orca Dot Net Test' })) as NugetState
    assert.equal(find(state), undefined)
  } finally {
    await rm(config, { force: true })
    await rm(feed, { recursive: true, force: true })
    await worker.deactivate()
  }
})

test('reports SDKs, runtimes and the dev certificate', async () => {
  const worker = await mountWorker(main, { host: host() })
  await worker.request('ctx.refresh', { force: true })
  const info = (await worker.request('env.info', { force: true })) as EnvInfo
  assert.ok(info.sdks.length > 0)
  assert.ok(info.runtimes.some((r) => r.name === 'Microsoft.NETCore.App'))
  assert.ok(info.activeSdk && info.sdks.some((s) => s.version === info.activeSdk))
  assert.ok(['trusted', 'untrusted', 'missing', 'unknown'].includes(info.devCert.state))
  await assert.rejects(worker.request('env.pinSdk', { version: 'latest!' }), /not an SDK version/)
  await worker.deactivate()
})

test('edits launch profile variables and user secrets', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', { force: true })) as Snapshot
  const api = snap.discovery!.projects.find((p) => p.name === 'Demo.Api')!
  assert.equal(api.userSecretsId, 'orcanet-demo-api')

  const launch = path.join(path.dirname(api.id), 'Properties', 'launchSettings.json')
  const original = await readFile(launch, 'utf8')
  try {
    const { project } = await worker.request('launch.setEnv', {
      projectId: api.id,
      profile: 'http',
      variables: { ASPNETCORE_ENVIRONMENT: 'Staging', FEATURE_X: 'on' }
    })
    const http = project.launchProfiles.find((p) => p.name === 'http')!
    assert.deepEqual(http.environmentVariables, { ASPNETCORE_ENVIRONMENT: 'Staging', FEATURE_X: 'on' })
    assert.equal(http.environment, 'Staging')
  } finally {
    await writeFile(launch, original, 'utf8')
  }

  const file = secretsFile('orcanet-demo-api')
  try {
    let secrets = await worker.request('secrets.set', { projectId: api.id, key: 'ConnectionStrings:Default', value: 'Server=x' })
    assert.deepEqual(secrets.values, { 'ConnectionStrings:Default': 'Server=x' })
    secrets = await worker.request('secrets.set', { projectId: api.id, key: 'Api:Key', value: 'k' })
    secrets = await worker.request('secrets.remove', { projectId: api.id, key: 'ConnectionStrings:Default' })
    assert.deepEqual(secrets.values, { 'Api:Key': 'k' })
    assert.equal(secrets.file, file)
  } finally {
    await rm(path.dirname(file), { recursive: true, force: true })
  }
  await worker.deactivate()
})

test('probes a running API and sends its .http requests', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', { force: true })) as Snapshot
  const api = snap.discovery!.projects.find((p) => p.name === 'Demo.Api')!
  const { files } = (await worker.request('http.files', {})) as { files: HttpFile[] }
  const file = files.find((f) => f.relPath === 'src/Demo.Api/Demo.Api.http')!
  assert.equal(file.projectId, api.id)
  assert.deepEqual(file.requests.map((r) => r.url), ['{{Demo.Api_HostAddress}}/openapi/v1.json', '{{Demo.Api_HostAddress}}/weatherforecast/'])

  const refused = await worker.request('http.send', { file: file.file, index: 1 })
  assert.match(refused.error ?? '', /refused|ECONNREFUSED/i)

  await worker.request('run.start', { projectId: api.id, profile: 'http' })
  await until(() => {
    const run = lastPost<DotnetState>(worker, 'dotnet.state')?.runs.find((r) => r.projectId === api.id)
    return run?.status === 'running' && run.urls.length ? run : undefined
  })
  try {
    const { links } = await worker.request('endpoints.probe', { projectId: api.id })
    const openapi = links.find((l) => l.kind === 'openapi')!
    assert.equal(openapi.url, 'http://localhost:5096/openapi/v1.json')
    assert.equal(openapi.ok, true)
    assert.equal(links.find((l) => l.kind === 'health')?.ok, false, 'the sample maps no health endpoint')

    const res = await worker.request('http.send', { file: file.file, index: 1 })
    assert.equal(res.error, null)
    assert.equal(res.status, 200)
    assert.equal(res.url, 'http://localhost:5096/weatherforecast/')
    assert.equal(JSON.parse(res.body).length, 5)
  } finally {
    await worker.request('run.stop', { projectId: api.id })
    await worker.deactivate()
  }
})

// ------------------------------------------------------------------ features 10–13

test('scaffolds a solution, projects, solution entries and references in an empty workspace', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'orcanet-scaffold-'))
  const h = mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'ws-new', branch: 'main', displayName: 'Shop', terminals: [] },
      'workspace.list': { workspaces: [{ id: 'ws-new', kind: 'folder', name: 'Shop', path: dir, branch: null, hostId: 'local' }], truncated: false },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host: h })
  try {
    const empty = (await worker.request('ctx.refresh', { force: true })) as Snapshot
    assert.match(empty.problem ?? '', /No \.sln/)
    const { templates, error } = await worker.request('scaffold.templates', {})
    assert.equal(error, null)
    assert.ok(templates.some((t) => t.shortNames.includes('classlib') && t.type === 'project'))
    const classlib = await worker.request('scaffold.template', { shortName: 'classlib' })
    assert.ok(classlib.options.some((o) => o.name === 'framework' && o.choices.length > 0))

    const sln = await worker.request('scaffold.create', { shortName: 'sln', name: 'Shop', outputDir: '' })
    assert.equal(sln.projects.length, 0)
    assert.ok(sln.files.some((f) => /Shop\.slnx?$/.test(f)))
    const slnId = ((await worker.request('ctx.refresh', { force: true })) as Snapshot).discovery!.solutions[0]?.id
    assert.ok(slnId, 'the new solution is discovered')

    const core = await worker.request('scaffold.create', {
      shortName: 'classlib',
      name: 'Shop.Core',
      outputDir: 'src/Shop.Core',
      options: { 'no-restore': true },
      solutionId: slnId,
      solutionFolder: 'src'
    })
    assert.equal(core.projects.length, 1)
    assert.match(core.steps[0], /Added to Shop\.slnx?/)
    const app = await worker.request('scaffold.create', { shortName: 'console', name: 'Shop.App', outputDir: 'src/Shop.App', options: { 'no-restore': true } })
    await assert.rejects(worker.request('scaffold.create', { shortName: 'console', name: '../escape', outputDir: '' }), /not a valid name/)
    await assert.rejects(worker.request('scaffold.create', { shortName: 'console', name: 'X', outputDir: '../outside' }), /inside the workspace/)

    let d = ((await worker.request('ctx.refresh', { force: true })) as Snapshot).discovery!
    const appId = d.projects.find((p) => p.name === 'Shop.App')!.id
    const coreId = d.projects.find((p) => p.name === 'Shop.Core')!.id
    assert.equal(app.projects[0], appId)
    assert.equal(d.solutions[0].folders[coreId], 'src')
    assert.deepEqual(d.looseProjectIds, [appId])

    const withRef = (await worker.request('scaffold.referenceAdd', { projectId: appId, referenceIds: [coreId] })).project
    assert.deepEqual(withRef.projectReferences.map((r) => r.toLowerCase()), [coreId.toLowerCase()])
    const noRef = (await worker.request('scaffold.referenceRemove', { projectId: appId, referenceId: coreId })).project
    assert.deepEqual(noRef.projectReferences, [])

    await worker.request('scaffold.solutionAdd', { solutionId: slnId, projectId: appId, folder: 'src' })
    d = ((await worker.request('ctx.refresh', { force: true })) as Snapshot).discovery!
    assert.deepEqual(d.looseProjectIds, [])
  } finally {
    await worker.deactivate()
    await rm(dir, { recursive: true, force: true })
  }
})

test('gives a second worktree its own ports and runs the API on them', async () => {
  const mainCheckout = path.join(path.dirname(sample), 'Demo-main')
  const h = mockHost({
    settings: { openBrowserOnStart: false },
    results: {
      'workspace.readContext': { workspaceId: 'ws-feature', branch: 'feature', displayName: 'Demo-feature', terminals: [] },
      'workspace.list': {
        workspaces: [
          { id: 'ws-main', kind: 'worktree', name: 'Demo', projectId: 'p1', path: mainCheckout, branch: 'main', hostId: 'local' },
          { id: 'ws-feature', kind: 'worktree', name: 'Demo-feature', projectId: 'p1', path: sample, branch: 'feature', hostId: 'local' }
        ],
        truncated: false
      },
      'project.list': { projects: [{ id: 'p1', name: 'Demo', kind: 'git', hostId: 'local', path: mainCheckout }], truncated: false },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host: h })
  const snap = (await worker.request('ctx.refresh', { force: true })) as Snapshot
  assert.deepEqual(snap.ports, { slot: 1, offset: 10, worktree: 'Demo-feature' })
  const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
  assert.deepEqual(h.data().storage.portSlots, { [key(mainCheckout)]: 0, [key(sample)]: 1 })
  const wt = await worker.request('worktrees.get', {})
  assert.deepEqual(wt.worktrees.map((w) => [w.name, w.slot, w.offset, w.current, w.main]), [
    ['Demo', 0, 0, false, true],
    ['Demo-feature', 1, 10, true, false]
  ])

  const api = snap.discovery!.projects.find((p) => p.name === 'Demo.Api')!
  const lastRun = () => lastPost<DotnetState>(worker, 'dotnet.state')?.runs.find((r) => r.projectId === api.id)
  try {
    const started = await worker.request('run.start', { projectId: api.id, profile: 'http' })
    assert.equal(started.portOffset, 10)
    assert.match(started.command, /--no-launch-profile/)
    const running = await until(() => (lastRun()?.status === 'running' && lastRun()!.urls.length ? lastRun() : undefined))
    assert.deepEqual(running.urls, ['http://localhost:5106'])
    assert.equal((await fetch('http://localhost:5106/weatherforecast')).status, 200)
  } finally {
    await worker.request('run.stop', { projectId: api.id })
  }
  // Off: the launch profile's own ports.
  const prefs = await worker.request('prefs.set', { worktreePorts: false })
  assert.equal(prefs.worktreePorts, false)
  assert.equal(((await worker.request('ctx.refresh', {})) as Snapshot).ports?.offset, 0)
  await worker.deactivate()
})

test('answers agent requests in .orcanet and keeps status.json current', async () => {
  const bridge = path.join(sample, '.orcanet')
  await rm(bridge, { recursive: true, force: true })
  const worker = await mountWorker(main, { host: host() })
  const readJson = (file: string) => async () => {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch {
      return undefined
    }
  }
  const untilAsync = async <T>(read: () => Promise<T | undefined>, ms = 180000): Promise<T> => {
    const end = Date.now() + ms
    for (;;) {
      const value = await read()
      if (value) return value
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  try {
    // Off by default: nothing is written into the worktree, and a request the repository ships is not run.
    await worker.request('ctx.refresh', { force: true })
    assert.deepEqual(await worker.request('agent.bridge', {}), { allowed: false, enabled: false })
    await mkdir(path.join(bridge, 'requests'), { recursive: true })
    await writeFile(path.join(bridge, 'requests', 'planted.json'), JSON.stringify({ action: 'build' }), 'utf8')
    await new Promise((r) => setTimeout(r, 5000))
    assert.equal(await readJson(path.join(bridge, 'status.json'))(), undefined)
    assert.deepEqual(await readdir(path.join(bridge, 'requests')), ['planted.json'])

    // The person switches it on for this worktree: status.json appears, the planted request is still never run.
    assert.deepEqual(await worker.request('agent.bridge', { enable: true }), { allowed: true, enabled: true })
    const status = await untilAsync(readJson(path.join(bridge, 'status.json')), 20000)
    assert.equal(path.resolve(status.workspace.root), path.resolve(sample))
    assert.match(await readFile(path.join(bridge, '.gitignore'), 'utf8'), /^\*$/m)
    assert.match(await readFile(path.join(bridge, 'README.md'), 'utf8'), /requests\//)
    await new Promise((r) => setTimeout(r, 5000))
    assert.equal(await readJson(path.join(bridge, 'results', 'planted.json'))(), undefined)
    assert.deepEqual(await readdir(path.join(bridge, 'requests')), ['planted.json'])
    await rm(path.join(bridge, 'requests', 'planted.json'), { force: true })

    await writeFile(path.join(bridge, 'requests', 'one.json'), JSON.stringify({ action: 'build', project: 'Demo.Core' }), 'utf8')
    await writeFile(path.join(bridge, 'requests', 'two.json'), JSON.stringify({ action: 'fly' }), 'utf8')
    const built = await untilAsync(readJson(path.join(bridge, 'results', 'one.json')))
    assert.equal(built.request.ok, true, built.request.message)
    assert.match(built.request.message, /Build succeeded: 0 error/)
    assert.equal(built.build.status, 'succeeded')
    const bad = await untilAsync(readJson(path.join(bridge, 'results', 'two.json')))
    assert.equal(bad.request.ok, false)
    assert.match(bad.request.message, /Unknown action/)

    const report = await worker.request('agent.run', { action: 'logs', project: 'nope' })
    assert.match(report.request!.message, /No project "nope"/)

    // Switched off again: requests are no longer picked up.
    assert.deepEqual(await worker.request('agent.bridge', { enable: false }), { allowed: true, enabled: false })
    await writeFile(path.join(bridge, 'requests', 'three.json'), JSON.stringify({ action: 'status' }), 'utf8')
    await new Promise((r) => setTimeout(r, 5000))
    assert.equal(await readJson(path.join(bridge, 'results', 'three.json'))(), undefined)
  } finally {
    await worker.deactivate()
    await rm(bridge, { recursive: true, force: true })
  }
})

test('tells which files Git tracks, so requests shipped with a repository are never run', async () => {
  const repo = fileURLToPath(new URL('..', import.meta.url))
  const tracked = await gitTracked(repo, 'samples/Demo')
  assert.ok(tracked, 'git answered')
  assert.ok(tracked!.has('samples/demo/demo.slnx'))
  assert.ok(!tracked!.has('samples/demo/.orcanet/requests/x.json'))
  assert.deepEqual(await gitTracked(tmpdir(), '.orcanet'), new Set())
})

test('puts errors from a dotnet build an agent ran into the Error List', async () => {
  const worker = await mountWorker(main, { host: host() })
  await worker.request('ctx.refresh', {})
  const decision = await worker.hooks.fire('agent.tool.after', {
    agent: 'claude',
    workspaceId: 'ws-1',
    tool: 'Bash',
    input: { command: 'dotnet build src/Demo.Api' },
    output: { stdout: "C:\\src\\Program.cs(3,5): error CS0103: The name 'foo' does not exist in the current context [C:\\src\\Demo.Api.csproj]\nBuild FAILED." }
  })
  assert.equal(decision.kind, 'continue')
  const state = await until(() => {
    const s = lastPost<DotnetState>(worker, 'dotnet.state')
    return s?.diagnostics.length ? s : undefined
  }, 5000)
  assert.equal(state.diagnostics[0].code, 'CS0103')
  assert.match(state.diagnosticsFrom ?? '', /^agent: dotnet build/)
  await worker.deactivate()
})

test('lists Docker state and diagnostics tools without failing when they are missing', async () => {
  const worker = await mountWorker(main, { host: host() })
  await worker.request('ctx.refresh', {})
  const c = await worker.request('containers.get', { force: true })
  assert.ok(c.docker, 'docker was checked')
  assert.deepEqual(c.dockerfiles, [])
  assert.deepEqual(c.aspire, [])
  const diag = await worker.request('diag.get', {})
  assert.deepEqual(Object.keys(diag.tools ?? {}).sort(), ['dotnet-counters', 'dotnet-dump', 'dotnet-gcdump', 'dotnet-trace'])
  assert.ok(diag.folder?.endsWith(path.join('.orcanet', 'diagnostics')))
  assert.ok(Array.isArray((await worker.request('diag.targets', {})).targets))
  await assert.rejects(worker.request('diag.read', { file: path.join(sample, 'Demo.slnx') }), /diagnostics folder/)
  await worker.deactivate()
  await rm(path.join(sample, '.orcanet'), { recursive: true, force: true })
})

test('answers only plain JSON, as Orca requires (no undefined fields)', async () => {
  const worker = await mountWorker(main, { host: host() })
  // Orca validates the answer object itself: a field set to undefined fails the request.
  const hasUndefined = (v: unknown): boolean =>
    v === undefined || (typeof v === 'number' && !Number.isFinite(v)) || (!!v && typeof v === 'object' && Object.values(v).some(hasUndefined))
  const snap = await worker.request('ctx.refresh', { force: true })
  assert.ok(!hasUndefined(snap), 'ctx.refresh has an undefined or non-finite value')
  for (const [name, input] of [
    ['worktrees.get', {}],
    ['agent.report', {}],
    ['diag.get', {}],
    ['containers.get', {}]
  ] as const)
    assert.ok(!hasUndefined(await worker.request(name, input)), `${name} has an undefined or non-finite value`)
  await worker.deactivate()
  await rm(path.join(sample, '.orcanet'), { recursive: true, force: true })
})

test('lists project folders for the Solution Explorer, without build output, and only inside the workspace', async () => {
  const worker = await mountWorker(main, { host: host() })
  const snap = (await worker.request('ctx.refresh', { force: true })) as Snapshot
  assert.deepEqual(snap.discovery!.workflows, [])
  assert.deepEqual(snap.discovery!.solutions[0].items, [])
  const apiDir = path.join(sample, 'src', 'Demo.Api')
  const { entries } = await worker.request('files.list', { dir: apiDir })
  const names = entries.map((e) => e.name)
  assert.ok(names.includes('Program.cs') && names.includes('Properties'))
  assert.ok(!names.includes('bin') && !names.includes('obj'), 'build output is left out')
  assert.ok(entries.findIndex((e) => !e.dir) > entries.findIndex((e) => e.dir), 'folders come first')
  await assert.rejects(worker.request('files.list', { dir: path.dirname(sample) }), /not in the workspace/)
  await worker.deactivate()
})

test('creates, publishes, edits, imports and deletes publish profiles', async () => {
  const h = host()
  const worker = await mountWorker(main, { host: h })
  const snap = (await worker.request('ctx.refresh', { force: true })) as Snapshot
  const cli = snap.discovery!.projects.find((p) => p.name === 'Demo.Cli')!
  const cliDir = path.dirname(cli.id)
  const out = await mkdtemp(path.join(tmpdir(), 'orcanet-publish-'))
  await writeFile(path.join(out, 'stale.txt'), 'left from an older publish', 'utf8')
  const secrets = () => Object.entries(h.data().secrets).filter(([k]) => k.startsWith('publish:'))
  try {
    const props = { ...newProfileProperties('folder', { kind: 'console', tfm: cli.targetFrameworks[0], projectName: cli.name }), PublishDir: `${out}${path.sep}`, DeleteExistingFiles: 'true' }
    const created = await worker.request('publish.save', { projectId: cli.id, name: 'FolderProfile', properties: props })
    assert.equal(created.profile.target, 'folder')
    assert.equal(created.profile.file, path.join(cliDir, 'Properties', 'PublishProfiles', 'FolderProfile.pubxml'))
    assert.match(await readFile(created.profile.file, 'utf8'), /<PublishProtocol>FileSystem<\/PublishProtocol>/)
    await assert.rejects(worker.request('publish.save', { projectId: cli.id, name: 'FolderProfile', properties: props }), /already has a profile/)
    await assert.rejects(worker.request('publish.save', { projectId: cli.id, name: 'bad/name', properties: props }), /file name/)

    // Publish: the folder is emptied first, then dotnet publish writes into it.
    const record = await worker.request('publish.run', { file: created.profile.file })
    assert.equal(record.status, 'running')
    await assert.rejects(worker.request('publish.run', { file: created.profile.file }), /publishing|in progress/i)
    let finished: PublishRecord | undefined
    const end = Date.now() + 300000
    while (!finished) {
      finished = (await worker.request('publish.get', {})).history.find((r) => r.id === record.id)
      if (!finished && Date.now() > end) throw new Error('timed out')
      if (!finished) await new Promise((r) => setTimeout(r, 500))
    }
    assert.equal(finished.status, 'succeeded', finished.error ?? '')
    assert.equal(finished.location, path.resolve(out))
    const files = await readdir(out)
    assert.ok(files.includes('Demo.Cli.dll'), `published files: ${files.join(', ')}`)
    assert.ok(!files.includes('stale.txt'), 'DeleteExistingFiles empties the folder first')
    assert.ok(h.data().storage.publishHistory, 'the history is kept in storage')

    // Edit: rename, add a runtime, keep the password in the secrets.
    const renamed = await worker.request('publish.save', {
      file: created.profile.file,
      projectId: cli.id,
      name: 'Local Folder',
      properties: { RuntimeIdentifier: 'win-x64', DeleteExistingFiles: '' },
      password: 'pw',
      savePassword: true
    })
    assert.equal(path.basename(renamed.profile.file), 'Local Folder.pubxml')
    assert.equal(renamed.profile.properties.RuntimeIdentifier, 'win-x64')
    assert.equal(renamed.profile.properties.PublishDir, `${out}${path.sep}`)
    assert.equal(renamed.profile.properties.DeleteExistingFiles, undefined)
    assert.equal(renamed.profile.hasPassword, true)
    assert.deepEqual(secrets().map(([, v]) => v), ['pw'])

    // A GitHub Actions workflow that publishes the same way.
    const workflow = await worker.request('publish.workflow', { file: renamed.profile.file })
    assert.match(await readFile(workflow.file, 'utf8'), /dotnet publish \\"\$PROJECT\\".* -r win-x64/)

    // Import an Azure publish profile: three profiles, passwords in the secrets only.
    const xml = `<publishData><publishProfile profileName="demo - Web Deploy" publishMethod="MSDeploy" publishUrl="demo.scm.azurewebsites.net:443" msdeploySite="demo" userName="$demo" userPWD="azure-pw" destinationAppUrl="https://demo.azurewebsites.net" /><publishProfile profileName="demo - FTP" publishMethod="FTP" publishUrl="ftps://ftp.example.net/site/wwwroot" ftpPassiveMode="True" userName="demo\$demo" userPWD="azure-pw" /></publishData>`
    const imported = await worker.request('publish.import', { projectId: cli.id, content: xml })
    assert.deepEqual(imported.profiles.map((p) => [p.name, p.target, p.hasPassword]), [['demo - FTP', 'ftp', true], ['demo - Web Deploy', 'webdeploy', true]])
    for (const p of imported.profiles) assert.ok(!(await readFile(p.file, 'utf8')).includes('azure-pw'), 'no password in the .pubxml')
    // Without its password a Web Deploy profile does not start.
    const webDeploy = imported.profiles.find((p) => p.target === 'webdeploy')!
    await worker.request('publish.setPassword', { file: webDeploy.file, password: null })
    await assert.rejects(worker.request('publish.run', { file: webDeploy.file }), /password/)

    const after = await worker.request('publish.delete', { file: renamed.profile.file })
    assert.deepEqual(after.profiles.filter((p) => p.projectId === cli.id).map((p) => p.name), ['demo - FTP', 'demo - Web Deploy'])
    assert.ok(!secrets().some(([, v]) => v === 'pw'), 'deleting a profile forgets its password')
    await assert.rejects(worker.request('publish.run', { file: path.join(cliDir, 'Program.cs') }), /not a publish profile/)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await rm(out, { recursive: true, force: true })
    await rm(path.join(cliDir, 'Properties'), { recursive: true, force: true })
    await rm(path.join(sample, '.github'), { recursive: true, force: true })
    await rm(path.join(sample, '.orcanet'), { recursive: true, force: true })
  }
})
