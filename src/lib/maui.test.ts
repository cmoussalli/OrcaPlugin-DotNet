// 15. MAUI and adb: pure parser tests (real adb output where it matters), run by `orca plugin test .`.
import { assert, test } from 'orca/testing'
import { parseProjectXml, parseTargetFrameworks } from './discovery.ts'
import { parseLine } from './logs.ts'
import {
  isAdbSerial,
  isAndroidPackage,
  isAppleUdid,
  isNetworkSerial,
  mauiFrameworks,
  mauiRunArgs,
  normalizeEndpoint,
  pairingQrText,
  pairingSecrets,
  parseAdbDevices,
  parseApplicationId,
  parseAvdName,
  parseAvds,
  parseConnectResult,
  parseDeviceProps,
  parseMdnsServices,
  parsePairResult,
  parsePid,
  parseSimctl,
  parseWlanIp,
  pickFramework,
  platformOf
} from './maui.ts'
import { qrEncode, qrVersionFor } from './qr.ts'

// The .NET 11 `dotnet new maui` project file, as generated (trimmed to what matters).
const TEMPLATE = `<Project Sdk="Microsoft.NET.Sdk">
	<PropertyGroup>
		<TargetFrameworks>net11.0-android</TargetFrameworks>
		<TargetFrameworks Condition="!$([MSBuild]::IsOSPlatform('linux'))">$(TargetFrameworks);net11.0-ios;net11.0-maccatalyst</TargetFrameworks>
		<TargetFrameworks Condition="$([MSBuild]::IsOSPlatform('windows'))">$(TargetFrameworks);net11.0-windows10.0.19041.0</TargetFrameworks>
		<!-- Uncomment to also build the tizen app. You will need to install tizen by following this: https://github.com/Samsung/Tizen.NET -->
		<!-- <TargetFrameworks>$(TargetFrameworks);net11.0-tizen</TargetFrameworks> -->
		<OutputType>Exe</OutputType>
		<UseMaui>true</UseMaui>
		<!-- App Identifier -->
		<ApplicationId>com.companyname.mauidemo</ApplicationId>
		<WindowsPackageType>None</WindowsPackageType>
	</PropertyGroup>
</Project>`

test('reads MAUI target frameworks built in conditional steps, ignoring comments', () => {
  assert.deepEqual(parseProjectXml(TEMPLATE).targetFrameworks, ['net11.0-android', 'net11.0-ios', 'net11.0-maccatalyst', 'net11.0-windows10.0.19041.0'])
  assert.equal(parseProjectXml(TEMPLATE).useMaui, true)
  assert.equal(parseApplicationId(TEMPLATE), 'com.companyname.mauidemo')
  assert.equal(parseApplicationId('<ApplicationId>com.$(Company).app</ApplicationId>'), null)
  // Same-file properties are filled in; a plain value replaces the list.
  assert.deepEqual(
    parseTargetFrameworks('<DotNetVersion>net9.0</DotNetVersion><TargetFrameworks>$(DotNetVersion)-android;$(DotNetVersion)-ios</TargetFrameworks>'),
    ['net9.0-android', 'net9.0-ios']
  )
  assert.deepEqual(parseTargetFrameworks('<TargetFramework>net8.0</TargetFramework><TargetFramework>net9.0</TargetFramework>'), ['net9.0'])
})

test('maps target frameworks to platforms and picks one as Visual Studio does', () => {
  assert.equal(platformOf('net9.0-android'), 'android')
  assert.equal(platformOf('net10.0-windows10.0.19041.0'), 'windows')
  assert.equal(platformOf('net9.0-maccatalyst'), 'maccatalyst')
  assert.equal(platformOf('net9.0'), null)
  const tfms = ['net11.0-android', 'net11.0-ios', 'net11.0-maccatalyst', 'net11.0-windows10.0.19041.0']
  const win = mauiFrameworks(tfms, 'win32')
  assert.deepEqual(win.filter((f) => f.supported).map((f) => f.platform), ['android', 'windows'])
  assert.equal(pickFramework(win, undefined, 'win32')?.platform, 'windows')
  assert.equal(pickFramework(win, 'net11.0-android', 'win32')?.platform, 'android')
  // A saved framework this machine cannot run falls back.
  assert.equal(pickFramework(win, 'net11.0-ios', 'win32')?.platform, 'windows')
  assert.equal(pickFramework(mauiFrameworks(tfms, 'darwin'), undefined, 'darwin')?.platform, 'maccatalyst')
  assert.equal(pickFramework(mauiFrameworks(tfms, 'linux'), undefined, 'linux')?.platform, 'android')
  assert.equal(pickFramework(mauiFrameworks(['net9.0-ios'], 'win32'), undefined, 'win32'), null)
})

test('builds the run command for each platform', () => {
  const base = { projectFile: 'C:\\src\\App\\App.csproj', configuration: 'Debug' }
  assert.deepEqual(mauiRunArgs({ ...base, tfm: 'net9.0-android', platform: 'android', androidSerial: 'emulator-5554' }), [
    'build', 'C:\\src\\App\\App.csproj', '-t:Run', '-f', 'net9.0-android', '-c', 'Debug', '-nologo', '--property:GenerateFullPaths=true', '-p:AdbTarget=-s emulator-5554'
  ])
  assert.ok(!mauiRunArgs({ ...base, tfm: 'net9.0-android', platform: 'android' }).some((a) => a.startsWith('-p:AdbTarget')))
  assert.ok(mauiRunArgs({ ...base, tfm: 'net9.0-android', platform: 'android', androidSdk: 'D:\\sdk' }).includes('-p:AndroidSdkDirectory=D:\\sdk'))
  assert.deepEqual(mauiRunArgs({ ...base, tfm: 'net9.0-windows10.0.19041.0', platform: 'windows' }).slice(0, 3), ['run', '--project', 'C:\\src\\App\\App.csproj'])
  assert.ok(mauiRunArgs({ ...base, tfm: 'net9.0-windows10.0.19041.0', platform: 'windows' }).includes('--property:WindowsPackageType=None'))
  assert.ok(!mauiRunArgs({ ...base, tfm: 'net9.0-windows10.0.19041.0', platform: 'windows', unpackaged: false }).includes('--property:WindowsPackageType=None'))
  assert.ok(mauiRunArgs({ ...base, tfm: 'net9.0-ios', platform: 'ios', appleUdid: 'ABC-123' }).includes('-p:_DeviceName=:v2:udid=ABC-123'))
})

test('parses adb devices -l', () => {
  const devices = parseAdbDevices(
    [
      '* daemon not running; starting now at tcp:5037',
      '* daemon started successfully',
      'List of devices attached',
      'AE3UVB6526008901       device product:LNA-NX1 model:LNA_NX1 device:HNLNA-M1 transport_id:1',
      'emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:3',
      '192.168.1.42:41235     device product:panther model:Pixel_7 device:panther transport_id:4',
      'adb-27181FDH2000XY-a1b2c3._adb-tls-connect._tcp device product:panther model:Pixel_7 device:panther transport_id:6',
      'ZY22H7KQ9F             unauthorized transport_id:5',
      '0123456789ABCDEF       no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:7',
      ''
    ].join('\r\n')
  )
  assert.equal(devices.length, 6)
  assert.deepEqual(
    devices.map((d) => [d.serial, d.state, d.kind, d.model]),
    [
      ['AE3UVB6526008901', 'device', 'usb', 'LNA NX1'],
      ['emulator-5554', 'device', 'emulator', 'sdk gphone64 x86 64'],
      ['192.168.1.42:41235', 'device', 'wifi', 'Pixel 7'],
      ['adb-27181FDH2000XY-a1b2c3._adb-tls-connect._tcp', 'device', 'wifi', 'Pixel 7'],
      ['ZY22H7KQ9F', 'unauthorized', 'usb', null],
      ['0123456789ABCDEF', 'no permissions', 'usb', null]
    ]
  )
  assert.equal(devices[0].transportId, '1')
  assert.equal(parseAdbDevices('List of devices attached\n\n').length, 0)
  assert.ok(isNetworkSerial('[fe80::1%wlan0]:5555'))
  assert.ok(!isNetworkSerial('emulator-5554'))
})

test('parses mDNS services, old and new formats', () => {
  const services = parseMdnsServices(
    'List of discovered mdns services\nadb-27181FDH2000XY-a1b2c3\t_adb-tls-connect._tcp\t192.168.1.42:41235\norcanet-k3j9x2m1qp\t_adb-tls-pairing._tcp\t192.168.1.42:37099\nadb-old  _adb._tcp.  192.168.1.9:5555\n'
  )
  assert.deepEqual(services, [
    { name: 'adb-27181FDH2000XY-a1b2c3', type: 'connect', address: '192.168.1.42:41235' },
    { name: 'orcanet-k3j9x2m1qp', type: 'pairing', address: '192.168.1.42:37099' },
    { name: 'adb-old', type: 'legacy', address: '192.168.1.9:5555' }
  ])
  assert.deepEqual(parseMdnsServices('List of discovered mdns services\n'), [])
})

test('reads adb connect and pair answers', () => {
  assert.equal(parseConnectResult('connected to 192.168.1.42:5555').ok, true)
  assert.equal(parseConnectResult('already connected to 192.168.1.42:5555').ok, true)
  const refused = parseConnectResult('cannot connect to 127.0.0.1:1: No connection could be made because the target machine actively refused it. (10061)')
  assert.equal(refused.ok, false)
  assert.ok(refused.message.startsWith('cannot connect'))
  assert.equal(parseConnectResult('failed to connect to 192.168.1.42:5555').ok, false)
  assert.equal(parseConnectResult('failed to authenticate to 192.168.1.42:41235\nconnected to 192.168.1.42:41235').ok, false)

  const paired = parsePairResult('Successfully paired to 192.168.1.42:37099 [guid=adb-27181FDH2000XY-a1b2c3]')
  assert.deepEqual([paired.ok, paired.guid], [true, 'adb-27181FDH2000XY-a1b2c3'])
  assert.equal(parsePairResult('Failed: Wrong password or connection was dropped.').ok, false)
  assert.equal(parsePairResult("error: protocol fault (couldn't read status message): No error").ok, false)
})

test('reads device properties, Wi-Fi address, AVDs and pids', () => {
  assert.equal(parseWlanIp('192.168.100.0/24 dev wlan0 proto kernel scope link src 192.168.100.64 \r\n'), '192.168.100.64')
  assert.equal(
    parseWlanIp('36: wlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500\n    inet 192.168.100.64/24 brd 192.168.100.255 scope global dynamic wlan0\n'),
    '192.168.100.64'
  )
  assert.equal(parseWlanIp('10.0.2.0/24 dev rmnet0 proto kernel scope link src 10.0.2.15'), null)
  assert.deepEqual(parseDeviceProps('16\r\n36\r\nHONOR\r\n'), { androidVersion: '16', apiLevel: 36, manufacturer: 'Honor' })
  assert.deepEqual(parseDeviceProps(''), { androidVersion: null, apiLevel: null, manufacturer: null })
  assert.equal(parseAvdName('Pixel_8_API_35\r\nOK\r\n'), 'Pixel_8_API_35')
  assert.deepEqual(parseAvds('INFO    | Storing crashdata in: C:\\tmp\nPixel_8_API_35\nMedium_Tablet_API_34\n'), ['Pixel_8_API_35', 'Medium_Tablet_API_34'])
  assert.equal(parsePid('3109\r\n'), 3109)
  assert.equal(parsePid(''), null)
})

test('normalizes endpoints and makes pairing secrets', () => {
  assert.equal(normalizeEndpoint('192.168.1.20'), '192.168.1.20:5555')
  assert.equal(normalizeEndpoint(' 192.168.1.20:41235 '), '192.168.1.20:41235')
  assert.equal(normalizeEndpoint('[fe80::1]:5555'), '[fe80::1]:5555')
  assert.equal(normalizeEndpoint('pixel.local'), 'pixel.local:5555')
  assert.equal(normalizeEndpoint('192.168.1.20:99999'), null)
  assert.equal(normalizeEndpoint('a b'), null)
  const { name, password } = pairingSecrets()
  assert.ok(/^orcanet-[a-z0-9]{10}$/.test(name))
  assert.ok(/^[A-Za-z0-9]{12}$/.test(password))
  assert.equal(pairingQrText('n', 'p'), 'WIFI:T:ADB;S:n;P:p;;')
})

test('parses iOS simulators', () => {
  const sims = parseSimctl(
    JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-17-5': [{ udid: 'A', name: 'iPhone 15', state: 'Shutdown', isAvailable: true }],
        'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: 'B', name: 'iPhone 16', state: 'Booted', isAvailable: true }],
        'com.apple.CoreSimulator.SimRuntime.watchOS-11-2': [{ udid: 'C', name: 'Watch', state: 'Shutdown', isAvailable: true }]
      }
    })
  )
  assert.deepEqual(sims.map((s) => [s.udid, s.runtime]), [['B', 'iOS 18.2'], ['A', 'iOS 17.5']])
  assert.deepEqual(parseSimctl('not json'), [])
})

test('colours logcat lines by level', () => {
  const t = parseLine('12-07 19:45:01.123  3109  3125 E AndroidRuntime: FATAL EXCEPTION: main', 'out', null)
  assert.deepEqual([t.level, t.category], ['error', 'AndroidRuntime'])
  assert.equal(parseLine('12-07 19:45:01.124  3109  3109 I DOTNET  : Hello from MAUI', 'out', null).level, 'info')
  assert.equal(parseLine('W/monodroid( 3109): something', 'out', null).level, 'warn')
  assert.equal(parseLine('12-07 19:45:01.124  3109  3109 F libc    : Fatal signal 11', 'out', null).level, 'critical')
})

test('encodes QR codes with valid structure', () => {
  const text = pairingQrText('orcanet-k3j9x2m1qp', 'Q7d9KxP2mZ4a')
  assert.equal(qrVersionFor(text.length), 4)
  assert.equal(qrVersionFor(213), 10)
  assert.equal(qrVersionFor(214), null)
  for (const sample of [text, 'A', 'x'.repeat(150)]) {
    const m = qrEncode(sample)
    const n = m.length
    assert.equal((n - 17) % 4, 0)
    // Finder pattern corners and the timing pattern.
    for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      assert.ok(m[y][x] && m[y][x + 6] && m[y + 6][x] && m[y + 6][x + 6] && m[y + 3][x + 3] && !m[y + 1][x + 1])
    }
    for (let i = 8; i < n - 8; i++) assert.equal(m[6][i], i % 2 === 0)
    assert.ok(m[n - 8][8], 'dark module')
    // Both copies of the format information agree.
    const a: boolean[] = []
    const b: boolean[] = []
    for (let i = 0; i <= 5; i++) a.push(m[i][8])
    a.push(m[7][8], m[8][8], m[8][7])
    for (let i = 9; i < 15; i++) a.push(m[8][14 - i])
    for (let i = 0; i < 8; i++) b.push(m[8][n - 1 - i])
    for (let i = 8; i < 15; i++) b.push(m[n - 15 + i][8])
    assert.deepEqual(a, b)
  }
  assert.throws(() => qrEncode('z'.repeat(300)))
})

test('accepts only plain adb serials, package names and simulator UDIDs', () => {
  for (const ok of ['emulator-5554', 'R5CT1234ABC', '192.168.1.20:5555', '[fe80::1]:5555', 'adb-R5CT123-AbCdEf._adb-tls-connect._tcp'])
    assert.ok(isAdbSerial(ok), ok)
  for (const bad of ['', '-s', '--help', 'a b', 'x;reboot', 'x&calc', 'x$(id)', 'x`id`', 'x"y', "x'y", 'x|y', 'x\ny', 'x%PATH%', 'a'.repeat(200)])
    assert.ok(!isAdbSerial(bad), JSON.stringify(bad))
  for (const ok of ['com.companyname.app', 'com.example.My_App2', 'a.b']) assert.ok(isAndroidPackage(ok), ok)
  for (const bad of ['app', 'com.example.app;reboot', 'com.example.app $(id)', '1com.app', 'com..app', 'com.app.', '.com.app', 'com.app\nreboot', 'com.ex-ample.app'])
    assert.ok(!isAndroidPackage(bad), JSON.stringify(bad))
  assert.ok(isAppleUdid('8E5D1A3C-2B4F-4C6D-9E8F-0A1B2C3D4E5F'))
  assert.ok(!isAppleUdid('x;rm -rf'))
  assert.throws(() => mauiRunArgs({ projectFile: 'A.csproj', tfm: 'net9.0-android', platform: 'android', configuration: 'Debug', androidSerial: 'x;reboot' }))
  assert.throws(() => mauiRunArgs({ projectFile: 'A.csproj', tfm: 'net9.0-ios', platform: 'ios', configuration: 'Debug', appleUdid: 'a b' }))
})

test('makes pairing secrets from a cryptographic source', () => {
  const seen = new Set(Array.from({ length: 20 }, () => pairingSecrets().password))
  assert.equal(seen.size, 20)
})
