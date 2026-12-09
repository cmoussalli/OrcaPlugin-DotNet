// 15. .NET MAUI: the platform a MAUI app runs on (Android, iOS, Mac Catalyst, Windows), the
// Android device or emulator it deploys to, and the adb tooling around it: device list, emulators,
// shell, logcat, screenshots, and wireless debugging (pair with a QR code or a pairing code,
// connect, and switching a USB device to Wi-Fi).
import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { logcatSource, MAUI_SOURCE, type AdbDevice, type MauiState, type ProjectInfo } from '../protocol.ts'
import {
  isAdbSerial,
  isAndroidPackage,
  isPairingCode,
  mauiFrameworks,
  mauiRunArgs,
  normalizeEndpoint,
  pairingQrText,
  pairingSecrets,
  parseAdbDevices,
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
  PLATFORM_LABEL
} from '../lib/maui.ts'
import { withUserFolders } from '../lib/proc.ts'
import { fail, isWindows, tail, type ExecHandle, type ExecResult, type FeatureHost } from './host.ts'

const QR_TIMEOUT_MS = 3 * 60_000
const BOOT_TIMEOUT_MS = 4 * 60_000
const MAX_RECENT = 8
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const exe = (name: string) => (isWindows ? `${name}.exe` : name)

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

/** What running a MAUI project takes: the dotnet command, and what to do once it deployed. */
export type MauiPlan = {
  args: string[]
  /** "Android · Pixel 7 (emulator-5554)", "Windows Machine". */
  target: string
  /** Device platforms deploy and return; Windows keeps `dotnet run` attached. */
  deployOnly: boolean
  /** Android: follow the app's logcat after the deploy. */
  follow: { serial: string; appId: string } | null
}

/** An Android app being followed after its deploy. */
export type Follow = { handle: ExecHandle; stopApp: () => Promise<void> }

const hostOf = (address: string): string => address.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')

/**
 * A Windows path without spaces (its 8.3 form), so it can be typed into any shell; the path itself
 * when there is none. The script is static and the path travels in an environment variable, so no
 * character in it (quotes, `%`, `&`) is ever parsed by a shell.
 */
function shortPath(file: string): Promise<string> {
  const script = '[Console]::Out.Write((New-Object -ComObject Scripting.FileSystemObject).GetFile($env:ORCANET_PATH).ShortPath)'
  return new Promise((resolve) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 10000, encoding: 'utf8', env: { ...process.env, ORCANET_PATH: file } },
      (error, stdout) => {
        const short = stdout?.trim()
        resolve(!error && short && !/\s/.test(short) ? short : file)
      }
    )
  )
}

/** A program path that can be typed as-is into cmd.exe, PowerShell or a POSIX shell. */
const PLAIN_PROGRAM = /^[A-Za-z0-9_.:\\/~-]+$/

function checkSerial(serial: unknown): string {
  if (!isAdbSerial(serial)) fail('invalid_params', 'That is not a valid adb device serial.')
  return serial
}

export class Maui {
  private state: MauiState = {
    os: process.platform,
    sdk: { path: null, source: null },
    adb: null,
    emulator: null,
    devices: [],
    avds: [],
    mdns: null,
    apple: [],
    qr: null,
    logcats: [],
    checkedAt: null,
    busy: null,
    error: null,
    message: null
  }
  /** getprop answers by serial and transport, so a list refresh does not ask every device again. */
  private readonly details = new Map<string, Pick<AdbDevice, 'manufacturer' | 'androidVersion' | 'apiLevel' | 'avd'>>()
  private readonly logcats = new Map<string, ExecHandle>()
  private qrTimer: ReturnType<typeof setTimeout> | null = null
  private qrBusy = false
  private disposed = false

  constructor(private readonly host: FeatureHost) {}

  private post(): MauiState {
    if (!this.disposed) this.host.orca.panels.post('dotnet.maui', this.state)
    return this.state
  }

  private say(ok: boolean, text: string): void {
    this.state.message = { ok, text }
    this.host.log(MAUI_SOURCE, `${ok ? '✓' : '✗'} ${text}`)
  }

  // ---------------------------------------------------------------- SDK and tools

  /** The Android SDK: the setting, ANDROID_HOME / ANDROID_SDK_ROOT, then Android Studio's and Visual Studio's folders. */
  private async locateSdk(): Promise<{ path: string | null; source: string | null }> {
    const env = withUserFolders(process.env)
    const home = homedir()
    const setting = (await this.host.setting<string>('androidSdk', '')).trim()
    const candidates: [string | undefined, string][] = [
      [setting, 'setting'],
      [env.ANDROID_HOME, 'ANDROID_HOME'],
      [env.ANDROID_SDK_ROOT, 'ANDROID_SDK_ROOT']
    ]
    if (isWindows)
      candidates.push(
        [path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Android', 'Sdk'), 'Android Studio'],
        [path.join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Android', 'android-sdk'), 'Visual Studio']
      )
    else if (process.platform === 'darwin')
      candidates.push([path.join(home, 'Library', 'Android', 'sdk'), 'Android Studio'], [path.join(home, 'Library', 'Developer', 'Xamarin', 'android-sdk-macosx'), 'Visual Studio'])
    else candidates.push([path.join(home, 'Android', 'Sdk'), 'Android Studio'], [path.join(home, 'Android', 'sdk'), 'Android Studio'])
    for (const [dir, source] of candidates)
      if (dir && (await exists(path.join(dir, 'platform-tools', exe('adb'))))) return { path: path.resolve(dir), source }
    return { path: null, source: null }
  }

  private async checkTools(): Promise<void> {
    const sdk = await this.locateSdk()
    this.state.sdk = sdk
    const adb = sdk.path ? path.join(sdk.path, 'platform-tools', exe('adb')) : 'adb'
    const emulator = sdk.path ? path.join(sdk.path, 'emulator', exe('emulator')) : null
    this.state.emulator = emulator && (await exists(emulator)) ? emulator : null
    const r = await this.run(adb, ['version'], { timeout: 10000 })
    const version = /Version\s+([\w.-]+)/i.exec(r.stdout)?.[1] ?? /Android Debug Bridge version\s+([\d.]+)/i.exec(r.stdout)?.[1] ?? null
    this.state.adb =
      r.code === 0
        ? { path: adb, version, error: null }
        : {
            path: null,
            version: null,
            error: sdk.path
              ? `adb did not run: ${tail(`${r.stdout}\n${r.stderr}`, 2)}`
              : 'No Android SDK found. Install Android Studio or Visual Studio\'s .NET MAUI workload, or set the SDK folder in Settings → Plugins → Orca Dot Net.'
          }
  }

  private async adbPath(): Promise<string> {
    if (!this.state.adb) await this.checkTools()
    if (!this.state.adb?.path) fail('unavailable', this.state.adb?.error ?? 'adb was not found.')
    return this.state.adb.path
  }

  /** Runs a tool with a time limit (adb connect to a missing host can hang for a long time). */
  private async run(file: string, args: string[], opts: { timeout?: number; log?: boolean } = {}): Promise<ExecResult> {
    const handle = this.host.exec(args, homedir(), { file, echo: !!opts.log, ...(opts.log ? { source: MAUI_SOURCE } : {}) })
    const timer = setTimeout(() => void handle.cancel(), opts.timeout ?? 15000)
    try {
      return await handle.done
    } finally {
      clearTimeout(timer)
    }
  }

  private async adb(args: string[], opts: { serial?: string; timeout?: number; log?: boolean } = {}): Promise<ExecResult> {
    return this.run(await this.adbPath(), opts.serial ? ['-s', checkSerial(opts.serial), ...args] : args, opts)
  }

  // ---------------------------------------------------------------- state

  async get(force = false): Promise<MauiState> {
    if (force || !this.state.checkedAt) {
      this.details.clear()
      await this.checkTools()
      await this.listAvds()
      await this.listApple()
    }
    if (this.state.adb?.path) await this.refreshDevices()
    this.state.checkedAt = Date.now()
    return this.post()
  }

  async devices(): Promise<MauiState> {
    if (!this.state.adb) await this.checkTools()
    if (this.state.adb?.path) await this.refreshDevices()
    await this.listApple()
    return this.post()
  }

  private async listAvds(): Promise<void> {
    if (!this.state.emulator) {
      this.state.avds = []
      return
    }
    const r = await this.run(this.state.emulator, ['-list-avds'], { timeout: 15000 })
    this.state.avds = parseAvds(r.stdout)
  }

  private async listApple(): Promise<void> {
    if (process.platform !== 'darwin') return
    const r = await this.run('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { timeout: 20000 })
    this.state.apple = r.code === 0 ? parseSimctl(r.stdout) : []
  }

  private async refreshDevices(): Promise<AdbDevice[]> {
    const r = await this.adb(['devices', '-l'], { timeout: 20000 })
    if (r.cancelled || (r.code !== 0 && !r.stdout.trim())) {
      this.state.error = `adb devices failed: ${tail(`${r.stdout}\n${r.stderr}`, 2) || 'no answer'}`
      return this.state.devices
    }
    const list = parseAdbDevices(r.stdout)
    await Promise.all(
      list
        .filter((d) => d.state === 'device')
        .map(async (d) => {
          const key = `${d.serial}|${d.transportId ?? ''}`
          let info = this.details.get(key)
          if (!info) {
            const props = await this.adb(['shell', 'getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.product.manufacturer'], { serial: d.serial, timeout: 8000 })
            const avd = d.kind === 'emulator' ? parseAvdName((await this.adb(['emu', 'avd', 'name'], { serial: d.serial, timeout: 5000 })).stdout) : null
            info = { ...parseDeviceProps(props.stdout), avd }
            if (props.code === 0) this.details.set(key, info)
          }
          Object.assign(d, info)
        })
    )
    this.state.devices = list
    this.state.error = null
    await this.refreshMdns()
    return list
  }

  private async refreshMdns(): Promise<void> {
    const check = await this.adb(['mdns', 'check'], { timeout: 8000 })
    const available = check.code === 0 && /mdns daemon|version/i.test(check.stdout) && !/unavailable|not supported/i.test(check.stdout)
    if (!available) {
      this.state.mdns = { available: false, services: [], error: tail(`${check.stdout}\n${check.stderr}`, 1) || 'adb has no mDNS discovery.' }
      return
    }
    const r = await this.adb(['mdns', 'services'], { timeout: 8000 })
    this.state.mdns = { available: true, services: parseMdnsServices(r.stdout), error: r.code === 0 ? null : tail(r.stderr, 1) }
  }

  // ---------------------------------------------------------------- emulators

  async startEmulator(avd: string, cold = false): Promise<MauiState> {
    if (!this.state.emulator) await this.checkTools()
    const emulator = this.state.emulator
    if (!emulator) fail('unavailable', 'The Android SDK has no emulator. Install it with the SDK Manager (Android Studio or Visual Studio).')
    if (!this.state.avds.includes(avd)) await this.listAvds()
    if (!this.state.avds.includes(avd)) fail('invalid_params', `No emulator named ${avd}.`)
    const args = ['-avd', avd, ...(cold ? ['-no-snapshot-load'] : [])]
    this.host.log(MAUI_SOURCE, `── ${new Date().toLocaleTimeString()} emulator ${args.join(' ')}`)
    // Detached so it outlives the worker; on Windows that also means no console window.
    const child = spawn(emulator, args, { detached: true, stdio: 'ignore', windowsHide: false, env: withUserFolders(process.env), cwd: path.dirname(emulator) })
    child.on('error', (error) => {
      this.say(false, `Could not start the emulator: ${error.message}`)
      this.post()
    })
    child.unref()
    this.say(true, `Starting ${avd}${cold ? ' (cold boot)' : ''}… It shows in the device list once it has booted.`)
    void this.waitForAvd(avd).then(() => this.post(), () => this.post())
    return this.post()
  }

  /** Waits until the emulator running `avd` has booted; answers its serial. */
  private async waitForAvd(avd: string, log?: (text: string) => void): Promise<string> {
    const end = Date.now() + BOOT_TIMEOUT_MS
    let said = false
    while (Date.now() < end && !this.disposed) {
      const devices = await this.refreshDevices()
      this.post()
      const d = devices.find((x) => x.kind === 'emulator' && x.avd === avd && x.state === 'device')
      if (d) {
        const boot = await this.adb(['shell', 'getprop sys.boot_completed'], { serial: d.serial, timeout: 5000 })
        if (boot.stdout.trim() === '1') {
          // A booted emulator's details may have been read before getprop answered.
          this.details.delete(`${d.serial}|${d.transportId ?? ''}`)
          return d.serial
        }
        if (!said) log?.(`── ${avd} is up as ${d.serial}; waiting for Android to finish booting…`)
        said = true
      }
      await sleep(3000)
    }
    fail('action_failed', `${avd} did not finish booting within ${BOOT_TIMEOUT_MS / 60000} minutes.`)
  }

  // ---------------------------------------------------------------- wireless debugging

  private async remember(endpoint: string): Promise<void> {
    const prefs = this.host.prefs()
    const recent = [endpoint, ...prefs.adbRecent.filter((e) => e.toLowerCase() !== endpoint.toLowerCase())].slice(0, MAX_RECENT)
    await this.host.setPrefs({ adbRecent: recent })
  }

  async pair(endpoint: string, code: string): Promise<MauiState> {
    const target = normalizeEndpoint(endpoint, 0)
    if (!target || target.endsWith(':0')) fail('invalid_params', 'Enter the IP address and port the phone shows under "Pair device with pairing code" (such as 192.168.1.20:37099).')
    if (!isPairingCode(code)) fail('invalid_params', 'The pairing code is the six digits the phone shows.')
    this.state.busy = `Pairing with ${target}…`
    this.post()
    try {
      const r = await this.adb(['pair', target, code.trim()], { timeout: 30000, log: true })
      const result = parsePairResult(`${r.stdout}\n${r.stderr}`)
      if (!result.ok) {
        this.say(
          false,
          r.cancelled || /protocol fault|refused|unable to connect/i.test(result.message)
            ? `${target} did not pair (${result.message}). Check the address and port, and keep the phone's pairing dialog open: they change each time it opens.`
            : result.message
        )
        return this.post()
      }
      this.say(true, `Paired with ${target}. Connecting…`)
      this.post()
      await this.connectAfterPairing(hostOf(target), result.guid)
    } finally {
      this.state.busy = null
    }
    return this.post()
  }

  /**
   * After pairing, the phone advertises `_adb-tls-connect._tcp` and adb usually connects by itself;
   * otherwise connect to the advertised port of the same host.
   */
  private async connectAfterPairing(host: string, guid: string | null): Promise<boolean> {
    for (let i = 0; i < 8 && !this.disposed; i++) {
      const devices = await this.refreshDevices()
      const connected = devices.find((d) => d.kind === 'wifi' && d.state === 'device' && (hostOf(d.serial) === host || (guid && d.serial.startsWith(guid))))
      if (connected) {
        this.say(true, `Connected to ${connected.model ?? connected.serial} over Wi-Fi.`)
        if (/^[\d.]+:\d+$/.test(connected.serial)) await this.remember(connected.serial)
        return true
      }
      const service = this.state.mdns?.services.find((s) => s.type === 'connect' && (hostOf(s.address) === host || (guid && s.name.startsWith(guid))))
      if (service) {
        const r = await this.adb(['connect', service.address], { timeout: 20000, log: true })
        const result = parseConnectResult(`${r.stdout}\n${r.stderr}`)
        if (result.ok) {
          await this.remember(service.address)
          await this.refreshDevices()
          this.say(true, `Connected to ${service.address} over Wi-Fi.`)
          return true
        }
      }
      await sleep(1500)
    }
    this.say(false, 'Paired, but the phone did not offer a connection yet. Enter the IP address and port shown at the top of the phone\'s Wireless debugging screen under Connect.')
    return false
  }

  async connect(endpoint: string): Promise<MauiState> {
    const target = normalizeEndpoint(endpoint)
    if (!target) fail('invalid_params', 'Enter an address such as 192.168.1.20:41235 (the port defaults to 5555).')
    this.state.busy = `Connecting to ${target}…`
    this.post()
    try {
      const r = await this.adb(['connect', target], { timeout: 20000, log: true })
      const result = parseConnectResult(`${r.stdout}\n${r.stderr}`)
      if (result.ok) {
        await this.remember(target)
        this.say(true, result.message)
      } else
        this.say(
          false,
          r.cancelled
            ? `${target} did not answer. Is the phone on the same network, with Wireless debugging on?`
            : /refused|10061|failed to connect/i.test(result.message) && !/\.local|_adb-tls/.test(target)
              ? `${result.message}. On Android 11+, pair first; the connect port changes each time Wireless debugging is turned on.`
              : result.message
        )
      await this.refreshDevices()
    } finally {
      this.state.busy = null
    }
    return this.post()
  }

  async disconnect(serial: string): Promise<MauiState> {
    checkSerial(serial)
    const r = await this.adb(['disconnect', serial], { timeout: 10000, log: true })
    this.say(r.code === 0 && !/error|no such/i.test(r.stdout + r.stderr), tail(`${r.stdout}\n${r.stderr}`, 1) || `Disconnected ${serial}.`)
    await this.refreshDevices()
    return this.post()
  }

  /** Android 10 and older: `adb tcpip` on a USB device, then connect to its Wi-Fi address. */
  async tcpip(serial: string, port = 5555): Promise<MauiState> {
    checkSerial(serial)
    const device = (await this.refreshDevices()).find((d) => d.serial === serial)
    if (!device || device.state !== 'device') fail('invalid_params', `${serial} is not connected.`)
    if (device.kind !== 'usb') fail('invalid_params', `${serial} is not on a USB cable.`)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('invalid_params', 'Pick a port from 1024 to 65535.')
    this.state.busy = `Switching ${device.model ?? serial} to Wi-Fi…`
    this.post()
    try {
      let ip = parseWlanIp((await this.adb(['shell', 'ip route'], { serial, timeout: 8000 })).stdout)
      ip ??= parseWlanIp((await this.adb(['shell', 'ip -f inet addr show wlan0'], { serial, timeout: 8000 })).stdout)
      if (!ip) {
        this.say(false, `${device.model ?? serial} has no Wi-Fi address. Connect it to the same Wi-Fi network as this computer.`)
        return this.post()
      }
      const t = await this.adb(['tcpip', String(port)], { serial, timeout: 15000, log: true })
      if (t.code !== 0 || /error/i.test(t.stderr)) {
        this.say(false, `adb tcpip failed: ${tail(`${t.stdout}\n${t.stderr}`, 2)}`)
        return this.post()
      }
      const endpoint = `${ip}:${port}`
      let result = { ok: false, message: '' }
      for (let i = 0; i < 4 && !result.ok; i++) {
        await sleep(1500)
        const r = await this.adb(['connect', endpoint], { timeout: 15000, log: true })
        result = parseConnectResult(`${r.stdout}\n${r.stderr}`)
      }
      if (result.ok) {
        await this.remember(endpoint)
        this.say(true, `Connected to ${endpoint} over Wi-Fi. You can unplug the cable.`)
      } else this.say(false, `The device listens on port ${port}, but ${endpoint} did not answer: ${result.message}. Check that this computer can reach it (same network, no client isolation).`)
      await this.refreshDevices()
    } finally {
      this.state.busy = null
    }
    return this.post()
  }

  async qrStart(): Promise<MauiState> {
    await this.adbPath()
    this.stopQr()
    const { name, password } = pairingSecrets()
    this.state.qr = { name, password, text: pairingQrText(name, password), startedAt: Date.now(), status: 'waiting', message: null }
    this.state.message = null
    this.host.log(MAUI_SOURCE, `── QR pairing: waiting for a phone to offer ${name} over mDNS`)
    this.scheduleQr(1500)
    return this.post()
  }

  async qrCancel(): Promise<MauiState> {
    this.stopQr()
    this.state.qr = null
    return this.post()
  }

  private stopQr(): void {
    if (this.qrTimer) clearTimeout(this.qrTimer)
    this.qrTimer = null
  }

  private scheduleQr(ms: number): void {
    this.stopQr()
    this.qrTimer = setTimeout(() => void this.pollQr(), ms)
  }

  /** Watches mDNS for the phone that scanned the code, pairs with its password, then connects. */
  private async pollQr(): Promise<void> {
    const qr = this.state.qr
    if (!qr || this.disposed || this.qrBusy || !['waiting'].includes(qr.status)) return
    if (Date.now() - qr.startedAt > QR_TIMEOUT_MS) {
      qr.status = 'expired'
      qr.message = 'No phone scanned the code in time. Show a new code to try again.'
      this.post()
      return
    }
    this.qrBusy = true
    try {
      await this.refreshMdns()
      if (this.state.mdns && !this.state.mdns.available) {
        qr.status = 'failed'
        qr.message = `adb cannot discover devices on the network (${this.state.mdns.error}). Use a pairing code instead.`
        return
      }
      const service = this.state.mdns?.services.find((s) => s.type === 'pairing' && s.name === qr.name)
      if (!service) return
      qr.status = 'pairing'
      qr.message = `Pairing with ${service.address}…`
      this.post()
      const r = await this.adb(['pair', service.address, qr.password], { timeout: 30000, log: true })
      const result = parsePairResult(`${r.stdout}\n${r.stderr}`)
      if (!result.ok) {
        qr.status = 'failed'
        qr.message = result.message
        return
      }
      qr.status = 'connecting'
      qr.message = 'Paired. Connecting…'
      this.post()
      const ok = await this.connectAfterPairing(hostOf(service.address), result.guid)
      qr.status = ok ? 'done' : 'failed'
      qr.message = this.state.message?.text ?? null
    } finally {
      this.qrBusy = false
      if (this.state.qr === qr && qr.status === 'waiting') this.scheduleQr(2000)
      this.post()
    }
  }

  async restartServer(): Promise<MauiState> {
    this.state.busy = 'Restarting the adb server…'
    this.post()
    try {
      await this.adb(['kill-server'], { timeout: 10000, log: true })
      await this.adb(['start-server'], { timeout: 20000, log: true })
      this.details.clear()
      await this.refreshDevices()
      this.say(true, 'Restarted the adb server.')
    } finally {
      this.state.busy = null
    }
    return this.post()
  }

  // ---------------------------------------------------------------- device tools

  async shell(serial: string): Promise<{ terminalId: string }> {
    checkSerial(serial)
    const adb = await this.adbPath()
    const workspaceId = this.host.discovery()?.workspaceId
    if (!workspaceId) fail('unavailable', 'Open a workspace in Orca first: the shell opens in one of its terminals.')
    // The terminal's shell is unknown (cmd, PowerShell, a Unix shell): keep the command free of
    // quotes on Windows (the 8.3 path), single-quote it on Unix, and refuse anything else.
    let program = adb
    if (!PLAIN_PROGRAM.test(program)) {
      if (isWindows) program = await shortPath(adb)
      else if (!/[\r\n\0]/.test(adb)) program = `'${adb.replace(/'/g, `'\\''`)}'`
    }
    if (isWindows ? !PLAIN_PROGRAM.test(program) : /[\r\n\0]/.test(program))
      fail('unavailable', `adb's path (${adb}) has characters a terminal would interpret. Move the Android SDK to a plain folder or set it in Settings → Plugins → Orca Dot Net.`)
    const device = this.state.devices.find((d) => d.serial === serial)
    return this.host.orca.host.call('terminal.create', { workspaceId, title: `adb shell ${device?.model ?? serial}`, command: `${program} -s ${serial} shell` })
  }

  async logcat(serial: string, stop = false): Promise<MauiState> {
    checkSerial(serial)
    const running = this.logcats.get(serial)
    if (stop || running) {
      await running?.cancel()
      return this.post()
    }
    const source = logcatSource(serial)
    this.host.clearLog(source)
    const handle = this.host.exec(['-s', serial, 'logcat', '-v', 'threadtime', '-T', '300'], homedir(), { file: await this.adbPath(), source })
    this.logcats.set(serial, handle)
    this.state.logcats = [...this.logcats.keys()]
    void handle.done.then(() => {
      this.logcats.delete(serial)
      this.state.logcats = [...this.logcats.keys()]
      this.post()
    })
    return this.post()
  }

  async screenshot(serial: string): Promise<{ name: string; base64: string }> {
    checkSerial(serial)
    const adb = await this.adbPath()
    const png = await new Promise<Buffer>((resolve, reject) =>
      execFile(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 20000, windowsHide: true }, (error, stdout) =>
        error ? reject(error) : resolve(stdout)
      )
    ).catch((error: Error) => fail('action_failed', `The screenshot failed: ${error.message}`))
    if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50) fail('action_failed', 'The device did not send a PNG. Unlock it and try again.')
    const device = this.state.devices.find((d) => d.serial === serial)
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    const name = `${(device?.model ?? serial).replace(/[^\w.-]+/g, '_')}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`
    return { name, base64: png.toString('base64') }
  }

  // ---------------------------------------------------------------- running MAUI apps

  /**
   * How to run a MAUI project with the picked framework and device. With `boot`, an emulator
   * picked as the target is started (and waited for) first.
   */
  async plan(project: ProjectInfo, configuration: string, log: (text: string) => void, boot = true): Promise<MauiPlan> {
    const prefs = this.host.prefs()
    const os = process.platform
    const frameworks = mauiFrameworks(project.targetFrameworks, os)
    if (!frameworks.length)
      fail('invalid_params', `${project.name} lists no platform target framework (net…-android, -ios, -maccatalyst or -windows) Orca Dot Net can read.`)
    const fw = pickFramework(frameworks, prefs.mauiFramework[project.relPath], os)
    if (!fw)
      fail('unavailable', `None of ${project.name}'s platforms run on this machine (${frameworks.map((f) => PLATFORM_LABEL[f.platform]).join(', ')}). iOS and Mac Catalyst need a Mac.`)

    if (fw.platform === 'android') {
      await this.adbPath()
      let serial = prefs.androidDevice
      if (serial && !serial.startsWith('avd:')) checkSerial(serial)
      if (serial.startsWith('avd:')) {
        const avd = serial.slice(4)
        const devices = await this.refreshDevices()
        const running = devices.find((d) => d.kind === 'emulator' && d.avd === avd && d.state === 'device')
        if (running) serial = running.serial
        else if (!boot) serial = ''
        else {
          log(`── starting the ${avd} emulator…`)
          await this.startEmulator(avd)
          serial = await this.waitForAvd(avd, log)
          log(`── ${avd} has booted as ${serial}`)
        }
      } else {
        const devices = await this.refreshDevices()
        this.post()
        const ready = devices.filter((d) => d.state === 'device')
        if (serial && !ready.some((d) => d.serial === serial)) {
          const known = devices.find((d) => d.serial === serial)
          fail('unavailable', known ? `${known.model ?? serial} is ${known.state}. ${known.state === 'unauthorized' ? 'Allow USB debugging on the phone.' : 'Reconnect it, or pick another device.'}` : `${serial} is not connected. Pick another device in the Devices window.`)
        }
        if (!serial) {
          if (!ready.length)
            fail('unavailable', this.state.avds.length ? 'No Android device is connected. Start an emulator or connect a phone in the Devices window.' : 'No Android device is connected. Plug in a phone with USB debugging on, or pair one over Wi-Fi in the Devices window.')
          serial = ready[0].serial
          if (ready.length > 1) log(`── ${ready.length} devices are connected; deploying to ${ready[0].model ?? serial}. Pick one in the Devices window.`)
        }
      }
      const device = this.state.devices.find((d) => d.serial === serial)
      const name = device?.avd ?? device?.model ?? serial
      return {
        args: mauiRunArgs({ projectFile: project.id, tfm: fw.tfm, platform: 'android', configuration, androidSerial: serial, androidSdk: this.state.sdk.source === 'setting' ? this.state.sdk.path : null }),
        target: `Android · ${name}${name !== serial && serial ? ` (${serial})` : ''}`,
        deployOnly: true,
        // Only a valid package name reaches `adb shell` (the device runs it through /bin/sh -c).
        follow: prefs.mauiLogcat && isAndroidPackage(project.applicationId) && serial ? { serial, appId: project.applicationId } : null
      }
    }
    if (fw.platform === 'ios') {
      const sim = prefs.appleDevice ? this.state.apple.find((d) => d.udid === prefs.appleDevice) : undefined
      return {
        args: mauiRunArgs({ projectFile: project.id, tfm: fw.tfm, platform: 'ios', configuration, appleUdid: prefs.appleDevice || undefined }),
        target: `iOS · ${sim ? `${sim.name} (${sim.runtime})` : 'default simulator'}`,
        deployOnly: true,
        follow: null
      }
    }
    return {
      args: mauiRunArgs({ projectFile: project.id, tfm: fw.tfm, platform: fw.platform, configuration, unpackaged: prefs.mauiUnpackaged }),
      target: PLATFORM_LABEL[fw.platform],
      deployOnly: fw.platform !== 'windows',
      follow: null
    }
  }

  /**
   * Follows a deployed Android app: finds its process, streams its logcat through `onLine`, and
   * ends when the app does. Null when the app's process never showed up.
   */
  async follow(f: { serial: string; appId: string }, onLine: (line: string, stream: 'out' | 'err') => void, log: (text: string) => void, stopped: () => boolean): Promise<Follow | null> {
    checkSerial(f.serial)
    if (!isAndroidPackage(f.appId)) {
      log(`── "${f.appId}" is not a valid Android package name; not following its logcat.`)
      return null
    }
    let pid: number | null = null
    for (let i = 0; i < 30 && !stopped() && !this.disposed; i++) {
      pid = parsePid((await this.adb(['shell', 'pidof', '-s', f.appId], { serial: f.serial, timeout: 5000 })).stdout)
      if (pid) break
      await sleep(1000)
    }
    if (!pid || stopped()) {
      if (!stopped()) log(`── ${f.appId} was deployed, but its process did not show up on ${f.serial}; not following its logcat.`)
      return null
    }
    log(`── ${f.appId} runs as pid ${pid}: following its logcat (Stop ends the app)`)
    const handle = this.host.exec(['-s', f.serial, 'logcat', '-v', 'threadtime', '-T', '500', `--pid=${pid}`], homedir(), { file: await this.adbPath(), echo: false, onLine })
    const watch = setInterval(() => {
      void this.adb(['shell', 'pidof', '-s', f.appId], { serial: f.serial, timeout: 5000 }).then((r) => {
        // A failed check (device gone) ends the logcat by itself.
        if (r.code === 0 && parsePid(r.stdout) === pid) return
        if (r.code !== 0 && r.code !== 1) return
        clearInterval(watch)
        log(`── ${f.appId} ended on the device`)
        void handle.cancel()
      })
    }, 3000)
    void handle.done.finally(() => clearInterval(watch))
    return {
      handle,
      stopApp: async () => {
        await this.adb(['shell', 'am', 'force-stop', f.appId], { serial: f.serial, timeout: 8000 })
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopQr()
    for (const h of this.logcats.values()) void h.cancel()
  }
}
