// .NET MAUI and Android tooling, pure: target framework platforms, `adb` output (devices, mDNS
// services, pair and connect answers), emulator and simulator lists, and the command that runs a
// MAUI app on a platform and device. Strings in, data out, so tests need no device.
import type { AdbDevice, AppleDevice, MauiPlatform, MdnsService } from '../protocol.ts'

// ------------------------------------------------------------------ platforms

export const PLATFORM_LABEL: Record<MauiPlatform, string> = {
  android: 'Android',
  ios: 'iOS',
  maccatalyst: 'Mac Catalyst',
  windows: 'Windows Machine',
  tizen: 'Tizen'
}

/** `net9.0-android` → android, `net9.0-windows10.0.19041.0` → windows; null for plain `net9.0`. */
export function platformOf(tfm: string): MauiPlatform | null {
  const m = /^net\d+(?:\.\d+)?-([a-z]+)/i.exec(tfm.trim())
  if (!m) return null
  const os = m[1].toLowerCase()
  return os === 'android' || os === 'ios' || os === 'maccatalyst' || os === 'windows' || os === 'tizen' ? os : null
}

/** Whether this machine can build and run a platform: Apple targets need a Mac, Windows needs Windows. */
export function platformRunsOn(platform: MauiPlatform, os: string): boolean {
  if (platform === 'ios' || platform === 'maccatalyst') return os === 'darwin'
  if (platform === 'windows') return os === 'win32'
  return true
}

export type MauiFramework = { tfm: string; platform: MauiPlatform; supported: boolean }

/** A project's platform target frameworks, in the project's order. */
export function mauiFrameworks(targetFrameworks: string[], os: string): MauiFramework[] {
  const out: MauiFramework[] = []
  for (const tfm of targetFrameworks) {
    const platform = platformOf(tfm)
    if (platform && !out.some((f) => f.tfm === tfm)) out.push({ tfm, platform, supported: platformRunsOn(platform, os) })
  }
  return out
}

/**
 * The framework to run: the saved one while the project still targets it, else what Visual Studio
 * starts with (Windows Machine on Windows, Android elsewhere), else the first this machine runs.
 */
export function pickFramework(frameworks: MauiFramework[], saved: string | undefined, os: string): MauiFramework | null {
  const runnable = frameworks.filter((f) => f.supported)
  const kept = saved ? runnable.find((f) => f.tfm === saved) : undefined
  if (kept) return kept
  const prefer: MauiPlatform[] = os === 'win32' ? ['windows', 'android'] : os === 'darwin' ? ['maccatalyst', 'ios', 'android'] : ['android']
  for (const p of prefer) {
    const f = runnable.find((x) => x.platform === p)
    if (f) return f
  }
  return runnable[0] ?? null
}

// ------------------------------------------------------------------ adb output

/** A device serial reached over the network: `192.168.1.20:5555`, `[fe80::1]:5555`, or an mDNS name. */
export function isNetworkSerial(serial: string): boolean {
  return /^(\d{1,3}\.){3}\d{1,3}:\d+$/.test(serial) || /^\[[0-9a-f:.%\w]+\]:\d+$/i.test(serial) || /\._adb-tls-connect\._tcp\.?$/i.test(serial)
}

/**
 * A serial safe to hand adb, MSBuild (`-p:AdbTarget=-s <serial>`) and a terminal: letters, digits
 * and `._:[]-` only, not starting with `-` (which adb would read as an option).
 */
export function isAdbSerial(serial: unknown): serial is string {
  return typeof serial === 'string' && serial.length > 0 && serial.length <= 128 && /^[A-Za-z0-9._:\[\]-]+$/.test(serial) && !serial.startsWith('-')
}

/**
 * An Android package name (`<ApplicationId>`): dot-separated identifiers, at least two. adb runs
 * `adb shell pidof`/`am force-stop` through the device's `/bin/sh -c`, so nothing else may pass.
 */
export function isAndroidPackage(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 255 && /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(id)
}

/** An iOS simulator UDID (hex and dashes). */
export const isAppleUdid = (udid: unknown): udid is string => typeof udid === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(udid)

/** `adb devices -l`: one row per device, `serial state key:value…` (state may hold spaces: "no permissions (…)"). */
export function parseAdbDevices(text: string): AdbDevice[] {
  const out: AdbDevice[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^List of devices/i.test(line) || line.startsWith('*') || /^adb server/i.test(line)) continue
    const m = /^(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    const [, serial, rest] = m
    const props: Record<string, string> = {}
    for (const p of rest.matchAll(/(\w+):(\S+)/g)) props[p[1]] = p[2]
    // The state is what precedes the first key:value (a URL inside "no permissions" is not a property).
    const firstProp = rest.search(/\b(product|model|device|transport_id|usb):\S/)
    const stateText = (firstProp >= 0 ? rest.slice(0, firstProp) : rest).trim()
    const emulator = /^emulator-\d+$/.test(serial)
    out.push({
      serial,
      state: /^no permissions/i.test(stateText) ? 'no permissions' : stateText.split(/\s+/)[0] || 'unknown',
      model: props.model ? props.model.replace(/_/g, ' ') : null,
      product: props.product ?? null,
      device: props.device ?? null,
      transportId: props.transport_id ?? null,
      kind: emulator ? 'emulator' : isNetworkSerial(serial) ? 'wifi' : 'usb',
      manufacturer: null,
      androidVersion: null,
      apiLevel: null,
      avd: null
    })
  }
  return out
}

/**
 * `adb mdns services`: `name<TAB>_adb-tls-connect._tcp<TAB>192.168.1.20:41235`. Older adbs end the
 * type with a dot and separate with spaces.
 */
export function parseMdnsServices(text: string): MdnsService[] {
  const out: MdnsService[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^List of discovered/i.test(line)) continue
    const m = /^(.+?)\s+(_[\w-]+\._(?:tcp|udp)\.?)\s+(\S+)$/.exec(line)
    if (!m) continue
    const type = m[2].replace(/\.$/, '')
    out.push({
      name: m[1].trim(),
      type: type === '_adb-tls-connect._tcp' ? 'connect' : type === '_adb-tls-pairing._tcp' ? 'pairing' : type === '_adb._tcp' ? 'legacy' : 'other',
      address: m[3]
    })
  }
  return out
}

/** The answer of `adb connect` (whose exit code is 0 even when it fails). */
export function parseConnectResult(text: string): { ok: boolean; message: string } {
  const t = text.trim()
  const line = t.split(/\r?\n/).find((l) => /connected to|cannot connect|failed to|unable to|error/i.test(l))?.trim() ?? t
  const ok = /^(already )?connected to /im.test(t) && !/cannot connect|failed to (authenticate|connect)/i.test(t)
  return { ok, message: line || (ok ? 'Connected.' : 'adb did not answer.') }
}

/** The answer of `adb pair`: "Successfully paired to 192.168.1.20:37099 [guid=adb-…]". */
export function parsePairResult(text: string): { ok: boolean; message: string; guid: string | null } {
  const t = text.trim()
  const ok = /Successfully paired to /i.test(t)
  const guid = /\[guid=([^\]]+)\]/.exec(t)?.[1] ?? null
  const line = t.split(/\r?\n/).find((l) => /paired|failed|error|wrong|unable/i.test(l))?.trim() ?? t
  return { ok, message: line || (ok ? 'Paired.' : 'adb did not answer.'), guid }
}

/** The device's Wi-Fi IPv4 address from `ip route` or `ip -f inet addr show wlan0`. */
export function parseWlanIp(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const route = /\bdev\s+(wlan\d+|swlan\d+|eth\d+)\b.*\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})/.exec(line)
    if (route) return route[2]
  }
  const addr = /\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\/\d+/.exec(text)
  return addr && !addr[1].startsWith('127.') ? addr[1] : null
}

/** `getprop` answers, one per line, in the order asked (version, API level, manufacturer). */
export function parseDeviceProps(text: string): { androidVersion: string | null; apiLevel: number | null; manufacturer: string | null } {
  const [release, sdk, manufacturer] = text.split(/\r?\n/).map((l) => l.trim())
  const api = Number(sdk)
  return {
    androidVersion: release || null,
    apiLevel: Number.isInteger(api) && api > 0 ? api : null,
    manufacturer: manufacturer ? manufacturer.charAt(0).toUpperCase() + manufacturer.slice(1).toLowerCase() : null
  }
}

/** `adb -s emulator-5554 emu avd name`: the AVD name, then "OK". */
export function parseAvdName(text: string): string | null {
  const name = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && l !== 'OK' && !/^KO\b|error/i.test(l))
  return name ?? null
}

/** `emulator -list-avds`; newer emulators mix in INFO and warning lines. */
export function parseAvds(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[\w.-]+$/.test(l) && !/^(INFO|WARNING|ERROR|ERR|WARN)\b/.test(l))
}

/** `host:port`, `host` (5555 is added), or `[ipv6]:port`; null when it is not an endpoint. */
export function normalizeEndpoint(input: string, defaultPort = 5555): string | null {
  const t = input.trim()
  if (!t || /\s/.test(t)) return null
  const v6 = /^\[([0-9a-f:.%\w]+)\](?::(\d{1,5}))?$/i.exec(t)
  if (v6) return `[${v6[1]}]:${v6[2] ?? defaultPort}`
  const m = /^([a-z0-9][a-z0-9.-]*)(?::(\d{1,5}))?$/i.exec(t)
  if (!m) return null
  const port = Number(m[2] ?? defaultPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return `${m[1]}:${port}`
}

/** The six-digit code Android shows under "Pair device with pairing code". */
export const isPairingCode = (code: string): boolean => /^\d{6}$/.test(code.trim())

/** What the QR code of "Pair device with QR code" holds: a service name and a password. */
export function pairingQrText(name: string, password: string): string {
  return `WIFI:T:ADB;S:${name};P:${password};;`
}

/** A uniform random number in [0, 1) from the OS's cryptographic generator (Web Crypto: this file also loads in the panel, which can't import node: modules). */
function secureRandom(): number {
  return globalThis.crypto.getRandomValues(new Uint32Array(1))[0] / 0x1_0000_0000
}

/** A random name and password for QR pairing, as Android Studio makes them (cryptographically random). */
export function pairingSecrets(random: () => number = secureRandom): { name: string; password: string } {
  const pick = (n: number, chars: string) => Array.from({ length: n }, () => chars[Math.floor(random() * chars.length)]).join('')
  const alnum = 'abcdefghijklmnopqrstuvwxyz0123456789'
  return { name: `orcanet-${pick(10, alnum)}`, password: pick(12, `${alnum}ABCDEFGHIJKLMNOPQRSTUVWXYZ`) }
}

// ------------------------------------------------------------------ Apple simulators

/** `xcrun simctl list devices available --json`: simulators grouped by runtime. */
export function parseSimctl(json: string): AppleDevice[] {
  let data: { devices?: Record<string, { udid: string; name: string; state: string; isAvailable?: boolean }[]> }
  try {
    data = JSON.parse(json)
  } catch {
    return []
  }
  const out: AppleDevice[] = []
  for (const [runtime, list] of Object.entries(data.devices ?? {})) {
    const m = /SimRuntime\.(iOS|tvOS|watchOS|xrOS|visionOS)-([\d-]+)$/.exec(runtime)
    if (!m || m[1] !== 'iOS') continue
    for (const d of list) if (d.isAvailable !== false) out.push({ udid: d.udid, name: d.name, runtime: `iOS ${m[2].replace(/-/g, '.')}`, state: d.state, kind: 'simulator' })
  }
  return out.sort((a, b) => Number(b.state === 'Booted') - Number(a.state === 'Booted') || b.runtime.localeCompare(a.runtime, undefined, { numeric: true }) || a.name.localeCompare(b.name))
}

// ------------------------------------------------------------------ running a MAUI app

export type MauiRunOptions = {
  projectFile: string
  tfm: string
  platform: MauiPlatform
  configuration: string
  /** adb serial of the Android target; '' lets adb pick the only device. */
  androidSerial?: string
  /** UDID of the iOS simulator. */
  appleUdid?: string
  /** Windows: run unpackaged (`WindowsPackageType=None`), which `dotnet run` needs. */
  unpackaged?: boolean
  /** An Android SDK folder to hand MSBuild (when found by Orca Dot Net rather than MSBuild). */
  androidSdk?: string | null
}

/**
 * The dotnet command that builds, deploys and starts the app. Device platforms use the `Run`
 * target (`dotnet build -t:Run`), which every MAUI SDK has; Windows runs through `dotnet run`,
 * which keeps the app attached so its output streams and Stop ends it.
 */
export function mauiRunArgs(o: MauiRunOptions): string[] {
  const common = ['-f', o.tfm, '-c', o.configuration]
  if (o.platform === 'windows')
    return ['run', '--project', o.projectFile, ...common, ...(o.unpackaged === false ? [] : ['--property:WindowsPackageType=None']), '--property:GenerateFullPaths=true']
  const args = ['build', o.projectFile, '-t:Run', ...common, '-nologo', '--property:GenerateFullPaths=true']
  if (o.platform === 'android') {
    if (o.androidSerial) {
      if (!isAdbSerial(o.androidSerial)) throw new Error(`${JSON.stringify(String(o.androidSerial).slice(0, 80))} is not a valid adb device serial.`)
      args.push(`-p:AdbTarget=-s ${o.androidSerial}`)
    }
    if (o.androidSdk) args.push(`-p:AndroidSdkDirectory=${o.androidSdk}`)
  }
  if (o.platform === 'ios' && o.appleUdid) {
    if (!isAppleUdid(o.appleUdid)) throw new Error(`${JSON.stringify(String(o.appleUdid).slice(0, 80))} is not a valid simulator UDID.`)
    args.push(`-p:_DeviceName=:v2:udid=${o.appleUdid}`)
  }
  return args
}

/** `<ApplicationId>` of a MAUI project (the Android package name), unless it is built from properties. */
export function parseApplicationId(xml: string): string | null {
  const values = [...xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<ApplicationId(?:\s[^>]*)?>([^<]*)<\/ApplicationId>/gi)].map((m) => m[1].trim())
  const id = values.pop()
  return id && !id.includes('$(') ? id : null
}

/** `adb shell pidof -s <package>`: the app's process id, or null when it is not running. */
export function parsePid(text: string): number | null {
  const n = Number(text.trim().split(/\s+/)[0])
  return Number.isInteger(n) && n > 0 ? n : null
}
