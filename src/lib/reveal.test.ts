import { assert, test } from 'orca/testing'
import { revealCommand } from './reveal.ts'

test('Explorer opens a folder and selects a file, quoted for paths with spaces', () => {
  assert.deepEqual(revealCommand('C:\\My App\\bin', true, 'win32'), { file: 'explorer.exe', args: ['"C:\\My App\\bin"'], verbatim: true })
  assert.deepEqual(revealCommand('C:\\My App\\run.cmd', false, 'win32'), { file: 'explorer.exe', args: ['/select,"C:\\My App\\run.cmd"'], verbatim: true })
})

test('Finder reveals a file; other desktops open its folder', () => {
  assert.deepEqual(revealCommand('/src/app/run.sh', false, 'darwin'), { file: 'open', args: ['-R', '/src/app/run.sh'], verbatim: false })
  assert.deepEqual(revealCommand('/src/app', true, 'darwin'), { file: 'open', args: ['/src/app'], verbatim: false })
  if (process.platform !== 'win32') assert.deepEqual(revealCommand('/src/app/run.sh', false, 'linux'), { file: 'xdg-open', args: ['/src/app'], verbatim: false })
})
