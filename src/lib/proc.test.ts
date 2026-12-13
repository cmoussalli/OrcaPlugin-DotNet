// Orca starts plugin workers without some user folder variables; NuGet restore then fails with
// "Value cannot be null. (Parameter 'path1')". These tests pin the fix.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { isTerminalSafe, isWindows, LIST_PROCESSES_SCRIPT, listDotnetProcesses, terminalCommand, withUserFolders } from './proc.ts'

/** process.env without the variables Orca's worker environment lacks. */
function trimmedEnv(): Record<string, string | undefined> {
  const drop = new Set(['appdata', 'localappdata', 'userprofile', 'homedrive', 'homepath', 'home', 'dotnet_cli_home'])
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.has(k.toLowerCase())))
}

test('fills the user folders NuGet needs', () => {
  const env = withUserFolders(trimmedEnv())
  if (isWindows) {
    assert.ok(env.USERPROFILE)
    assert.equal(env.APPDATA, `${env.USERPROFILE}\\AppData\\Roaming`)
    assert.equal(env.LOCALAPPDATA, `${env.USERPROFILE}\\AppData\\Local`)
  } else assert.ok(env.HOME)
})

test('keeps values that are already set, whatever their case', () => {
  const env = withUserFolders({ ...trimmedEnv(), AppData: 'X:\\Custom' })
  if (isWindows) {
    assert.equal(env.AppData, 'X:\\Custom')
    assert.equal(env.APPDATA, undefined, 'no second, differently cased APPDATA')
  }
})

test('dotnet restore works from a worker environment without user folders', async () => {
  const project = fileURLToPath(new URL('../../samples/Demo/src/Demo.Core/Demo.Core.csproj', import.meta.url))
  const run = (env: Record<string, string | undefined>) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      const child = spawn('dotnet', ['restore', project, '--force', '-nologo'], { env, windowsHide: true })
      let out = ''
      child.stdout?.on('data', (c) => (out += c))
      child.stderr?.on('data', (c) => (out += c))
      child.on('close', (code) => resolve({ code, out }))
    })
  const broken = await run(trimmedEnv())
  assert.notEqual(broken.code, 0, 'the trimmed environment reproduces the failure')
  const fixed = await run(withUserFolders(trimmedEnv()))
  assert.equal(fixed.code, 0, fixed.out)
})

test('refuses terminal arguments a Windows shell would interpret', () => {
  const plain = ['run', '--project', 'C:\\src\\My App\\Api.csproj', '--launch-profile', 'https', '--', '--urls', 'http://localhost:5010;https://localhost:5011']
  assert.equal(
    terminalCommand(plain, 'dotnet', true),
    'dotnet run --project "C:\\src\\My App\\Api.csproj" --launch-profile https -- --urls "http://localhost:5010;https://localhost:5011"'
  )
  for (const bad of ['x" & calc & "', 'a%PATH%b', '$(calc)', 'a`b', 'a^b', 'a|b', 'a>b', 'a!b', 'a\nb', 'a\u2019; calc; \u2019', 'a\u201Cb'])
    assert.throws(() => terminalCommand(['run', '--launch-profile', bad], 'dotnet', true))
  // POSIX single quotes are literal, but a line break would still end the command.
  assert.equal(terminalCommand(['run', "it's $(id)"], 'dotnet', false), "dotnet run 'it'\\''s $(id)'")
  assert.throws(() => terminalCommand(['run', 'a\nb'], 'dotnet', false))
  assert.ok(isTerminalSafe('plain', true))
})

test('keeps the process-listing PowerShell script free of paths', async () => {
  assert.ok(!/-like/.test(LIST_PROCESSES_SCRIPT), 'roots are not pasted into a -like pattern')
  assert.match(LIST_PROCESSES_SCRIPT, /\$env:ORCANET_ROOTS/)
  if (isWindows) {
    // A root with PowerShell's Unicode quotes and a subexpression must not break the script.
    const list = await listDotnetProcesses([`C:\nowhere\u2019; Start-Process calc; \u2019$(exit 1)`])
    assert.ok(Array.isArray(list))
  }
})
