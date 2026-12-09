// 15. MAUI and devices: the platform and device a MAUI app runs on (also on the standard toolbar),
// the Android devices and emulators adb sees, and a wireless debugging helper: pair with a QR code
// or a pairing code (Android 11+), connect by address, or switch a USB device to Wi-Fi (Android 10-).
import type { AdbDevice, MauiPlatform, MauiState, ProjectInfo, QrPairing, RunInfo } from '../../protocol'
import { LIVE_STATUSES, MAUI_SOURCE, logcatSource } from '../../protocol'
import { mauiFrameworks, pickFramework, PLATFORM_LABEL, type MauiFramework } from '../../lib/maui'
import { qrEncode, qrPath } from '../../lib/qr'
import { ctx, type ToolModule } from '../ctx'
import { h, type Child } from '../dom'
import { checkbox, confirmTb, empty, field, ic, section, select, sep, tb } from '../ui'

type Mode = 'qr' | 'code' | 'connect' | 'usb'

const F = {
  state: null as MauiState | null,
  loading: false,
  project: '',
  mode: 'qr' as Mode,
  pairEndpoint: '',
  pairCode: '',
  connectEndpoint: '',
  port: '5555',
  /** Toolbar listeners: the device pickers there follow this state too. */
  listeners: [] as (() => void)[]
}

export function setMauiState(state: MauiState): void {
  F.state = state
  ctx.redraw()
  for (const l of F.listeners) l()
}

export const onMauiState = (listener: () => void): void => void F.listeners.push(listener)
export const mauiState = (): MauiState | null => F.state

async function load(force = false): Promise<void> {
  F.loading = true
  ctx.redraw()
  const s = await ctx.call<MauiState>('maui.get', force ? { force } : {}, 120000)
  F.loading = false
  if (s) setMauiState(s)
  else ctx.redraw()
}

/** Loads devices once, for the toolbar's pickers. */
export function ensureMaui(): void {
  if (!F.state && !F.loading) void load()
}

/** Runs a device request; its answer (or error) lands in the window. */
async function act(name: string, input: Record<string, unknown> = {}, timeoutMs = 120000): Promise<MauiState | null> {
  const r = await ctx.tryCall<MauiState>(name, input, timeoutMs)
  if (r.ok) {
    setMauiState(r.value)
    return r.value
  }
  if (F.state) {
    F.state = { ...F.state, busy: null, message: { ok: false, text: r.error } }
    ctx.redraw()
  } else ctx.banner(r.error)
  return null
}

// ------------------------------------------------------------------ platform and device (shared with the toolbar)

const guessOs = (): string => (/Win/i.test(navigator.platform) ? 'win32' : /Mac/i.test(navigator.platform) ? 'darwin' : 'linux')
const os = (): string => F.state?.os ?? guessOs()

export function frameworksOf(p: ProjectInfo): MauiFramework[] {
  return mauiFrameworks(p.targetFrameworks, os())
}

export function currentFramework(p: ProjectInfo): MauiFramework | null {
  return pickFramework(frameworksOf(p), ctx.prefs()?.mauiFramework[p.relPath], os())
}

export const PLATFORM_ICON: Record<MauiPlatform, string> = { android: 'android', ios: 'apple', maccatalyst: 'apple', windows: 'windows', tizen: 'device' }

export function frameworkOptions(p: ProjectInfo): { value: string; label: string; platform: MauiPlatform; disabled?: boolean }[] {
  const fws = frameworksOf(p)
  const many = (platform: MauiPlatform) => fws.filter((f) => f.platform === platform).length > 1
  return fws.map((f) => ({
    value: f.tfm,
    platform: f.platform,
    label: `${PLATFORM_LABEL[f.platform]}${many(f.platform) ? ` (${f.tfm})` : ''}${f.supported ? '' : f.platform === 'windows' ? ' (needs Windows)' : ' (needs a Mac)'}`,
    disabled: !f.supported
  }))
}

export async function setFramework(p: ProjectInfo, tfm: string): Promise<void> {
  await ctx.setPrefs({ mauiFramework: { [p.relPath]: tfm } })
  const fw = frameworksOf(p).find((f) => f.tfm === tfm)
  if (fw && (fw.platform === 'android' || fw.platform === 'ios')) ensureMaui()
}

export const deviceName = (d: AdbDevice): string =>
  [d.avd ? d.avd.replace(/_/g, ' ') : null, !d.avd && d.manufacturer && d.model && !d.model.toLowerCase().startsWith(d.manufacturer.toLowerCase()) ? d.manufacturer : null, d.avd ? null : d.model]
    .filter(Boolean)
    .join(' ') || d.serial

const androidLabel = (d: AdbDevice): string => [d.androidVersion ? `Android ${d.androidVersion}` : null, d.apiLevel ? `API ${d.apiLevel}` : null].filter(Boolean).join(' · ')

/** The device picker's entries for a platform: connected devices, emulators to boot, simulators. */
export function deviceOptions(platform: MauiPlatform): { value: string; label: string; disabled?: boolean }[] {
  const s = F.state
  const prefs = ctx.prefs()
  if (platform === 'android') {
    const saved = prefs?.androidDevice ?? ''
    const out: { value: string; label: string; disabled?: boolean }[] = [{ value: '', label: 'First connected device' }]
    const devices = s?.devices ?? []
    for (const d of devices) {
      const ready = d.state === 'device'
      const via = d.kind === 'wifi' ? ' (Wi-Fi)' : d.kind === 'emulator' ? ' (emulator)' : ''
      out.push({ value: d.serial, label: `${deviceName(d)}${via}${ready ? (androidLabel(d) ? ` · ${androidLabel(d)}` : '') : ` · ${d.state}`}`, disabled: !ready })
    }
    for (const avd of s?.avds ?? [])
      if (!devices.some((d) => d.avd === avd)) out.push({ value: `avd:${avd}`, label: `Start emulator: ${avd.replace(/_/g, ' ')}` })
    if (saved && !out.some((o) => o.value === saved))
      out.push({ value: saved, label: saved.startsWith('avd:') ? `Emulator ${saved.slice(4)} (missing)` : `${saved} (not connected)` })
    return out
  }
  if (platform === 'ios') {
    const saved = prefs?.appleDevice ?? ''
    const out = [{ value: '', label: 'Default simulator' }, ...(s?.apple ?? []).map((d) => ({ value: d.udid, label: `${d.name} · ${d.runtime}${d.state === 'Booted' ? ' (booted)' : ''}` }))]
    if (saved && !out.some((o) => o.value === saved)) out.push({ value: saved, label: `${saved} (missing)` })
    return out
  }
  return []
}

export const deviceValue = (platform: MauiPlatform): string => (platform === 'android' ? ctx.prefs()?.androidDevice ?? '' : platform === 'ios' ? ctx.prefs()?.appleDevice ?? '' : '')

export async function setDevice(platform: MauiPlatform, value: string): Promise<void> {
  if (platform === 'android') await ctx.setPrefs({ androidDevice: value })
  else if (platform === 'ios') await ctx.setPrefs({ appleDevice: value })
  for (const l of F.listeners) l()
}

/** Opens the window on a project's platform settings. */
export function devicesFor(p: ProjectInfo): void {
  F.project = p.relPath
}

// ------------------------------------------------------------------ actions

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    ctx.flash('Copied.', 'copy', 2000)
  } catch {
    ctx.flash(text, 'info', 6000)
  }
}

async function screenshot(d: AdbDevice): Promise<void> {
  ctx.flash(`Taking a screenshot of ${deviceName(d)}…`, 'camera')
  const r = await ctx.call<{ name: string; base64: string }>('adb.screenshot', { serial: d.serial }, 60000)
  if (!r) return
  const bin = atob(r.base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  if (await ctx.saveAs(bytes.buffer, r.name)) ctx.flash('Screenshot saved.', 'check')
}

async function logcat(d: AdbDevice): Promise<void> {
  const on = F.state?.logcats.includes(d.serial)
  await act('adb.logcat', { serial: d.serial, ...(on ? { stop: true } : {}) })
  if (!on) ctx.showOutput(logcatSource(d.serial))
}

async function shell(d: AdbDevice): Promise<void> {
  const r = await ctx.call<{ terminalId: string }>('adb.shell', { serial: d.serial }, 30000)
  if (r) ctx.flash(`Opened adb shell for ${deviceName(d)} in a terminal.`, 'terminal')
}

async function pair(): Promise<void> {
  const s = await act('adb.pair', { endpoint: F.pairEndpoint, code: F.pairCode }, 120000)
  if (s?.message?.ok) F.pairCode = ''
}

async function connect(endpoint = F.connectEndpoint): Promise<void> {
  const s = await act('adb.connect', { endpoint }, 60000)
  if (s?.message?.ok && endpoint === F.connectEndpoint) F.connectEndpoint = ''
}

async function forget(endpoint: string): Promise<void> {
  await ctx.setPrefs({ adbRecent: (ctx.prefs()?.adbRecent ?? []).filter((e) => e !== endpoint) })
}

// ------------------------------------------------------------------ rendering

function qrSvg(text: string): SVGSVGElement {
  const modules = qrEncode(text)
  const size = modules.length + 8
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`)
  svg.setAttribute('width', String(size * 5))
  svg.setAttribute('height', String(size * 5))
  svg.setAttribute('shape-rendering', 'crispEdges')
  svg.setAttribute('class', 'qr')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', 'QR code for wireless debugging pairing')
  const bg = document.createElementNS(NS, 'rect')
  bg.setAttribute('width', String(size))
  bg.setAttribute('height', String(size))
  bg.setAttribute('fill', '#fff')
  const path = document.createElementNS(NS, 'path')
  path.setAttribute('d', qrPath(modules))
  path.setAttribute('fill', '#000')
  svg.append(bg, path)
  return svg
}

function runPanel(s: MauiState): Child[] {
  const projects = ctx.projects().filter((p) => p.kind === 'maui')
  if (!projects.length)
    return [section('Run a MAUI app'), h('div', { class: 'note' }, 'No .NET MAUI project in this workspace (a project with ', h('code', null, '<UseMaui>true</UseMaui>'), '). The devices below work for any Android app.')]
  const p = projects.find((x) => x.relPath === F.project) ?? projects[0]
  const fws = frameworksOf(p)
  const fw = currentFramework(p)
  const run: RunInfo | undefined = ctx.runOf(p.id)
  const live = !!run && LIVE_STATUSES.includes(run.status)
  const prefs = ctx.prefs()
  const devs = fw ? deviceOptions(fw.platform) : []
  return [
    section(
      'Run a MAUI app',
      projects.length > 1 ? select({ value: p.relPath, options: projects.map((x) => ({ value: x.relPath, label: x.name })), onChange: (v) => ((F.project = v), ctx.redraw()) }) : h('b', null, p.name)
    ),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Platform:'),
      fws.map((f) =>
        tb(PLATFORM_ICON[f.platform], f.supported ? `Run on ${PLATFORM_LABEL[f.platform]} (${f.tfm})` : `${PLATFORM_LABEL[f.platform]} needs ${f.platform === 'windows' ? 'Windows' : 'a Mac'}`, () => setFramework(p, f.tfm), {
          label: PLATFORM_LABEL[f.platform],
          on: fw?.tfm === f.tfm,
          disabled: !f.supported
        })
      ),
      fws.length ? null : h('span', { class: 'note warn' }, 'Its TargetFrameworks list no platform (net…-android, -ios, -maccatalyst, -windows).')
    ),
    fw && devs.length
      ? h(
          'div',
          { class: 'form-row' },
          h('span', { class: 'label' }, fw.platform === 'android' ? 'Device:' : 'Simulator:'),
          select({ value: deviceValue(fw.platform), options: devs, onChange: (v) => setDevice(fw.platform, v), width: '360px' })
        )
      : null,
    h(
      'div',
      { class: 'form-row' },
      live
        ? tb('stop', `Stop ${p.name}`, () => ctx.call('run.stop', { projectId: p.id }), { label: 'Stop' })
        : tb('play', fw ? `Build, deploy and start ${p.name} on ${PLATFORM_LABEL[fw.platform]}` : 'Pick a platform', () => ctx.startProject(p), { label: 'Run', disabled: !fw }),
      tb('terminal', 'Run in a new Orca terminal', () => ctx.call('run.terminal', { projectId: p.id }), { label: 'In Terminal', disabled: !fw }),
      sep(),
      fw?.platform === 'windows'
        ? checkbox('Unpackaged', prefs?.mauiUnpackaged ?? true, (v) => ctx.setPrefs({ mauiUnpackaged: v }), 'Run with WindowsPackageType=None: dotnet run cannot start a packaged (MSIX) app')
        : null,
      fw?.platform === 'android'
        ? checkbox('Follow app logcat', prefs?.mauiLogcat ?? true, (v) => ctx.setPrefs({ mauiLogcat: v }), 'After deploying, show the app\'s logcat in its Output and keep the run up until the app ends; Stop closes the app')
        : null,
      run ? h('span', { class: `chip ${run.status}`, title: run.command }, h('span', { class: 'dot' }), `${run.status}${run.target ? ` · ${run.target}` : ''}`) : null,
      run ? tb('output-pane', 'Show its output', () => ctx.showOutput(p.id)) : null
    ),
    fw?.platform === 'android' && !p.applicationId
      ? h('div', { class: 'note warn' }, 'The project has no plain <ApplicationId>, so its logcat cannot be followed after a deploy.')
      : null
  ]
}

function deviceRow(d: AdbDevice, target: string): HTMLTableRowElement {
  const ready = d.state === 'device'
  const logging = F.state?.logcats.includes(d.serial)
  const busy = !!F.state?.busy
  return h(
    'tr',
    { class: target === d.serial ? 'sel' : '', title: [d.product, d.device, d.transportId ? `transport ${d.transportId}` : null].filter(Boolean).join(' · ') },
    h('td', { class: 'ic-cell' }, ic(d.kind === 'emulator' ? 'emulator' : 'device')),
    h('td', null, target === d.serial ? h('b', null, deviceName(d)) : deviceName(d)),
    h('td', { class: 'muted' }, d.serial),
    h('td', null, h('span', { class: 'inline-ic' }, ic(d.kind === 'wifi' ? 'wifi' : d.kind === 'usb' ? 'usb' : 'emulator'), d.kind === 'wifi' ? 'Wi-Fi' : d.kind === 'usb' ? 'USB' : 'Emulator')),
    h('td', { class: ready ? 'muted' : 'err' }, ready ? androidLabel(d) : d.state === 'unauthorized' ? 'unauthorized: allow USB debugging on the phone' : d.state),
    h(
      'td',
      { class: 'actions-cell' },
      ready && target !== d.serial ? tb('check', 'Deploy MAUI apps to this device', () => setDevice('android', d.serial), { label: 'Use' }) : null,
      ready ? tb('terminal', 'adb shell in a terminal', () => shell(d)) : null,
      ready ? tb('output-pane', logging ? 'Stop its logcat' : 'Stream its logcat into the Output window', () => logcat(d), { on: !!logging }) : null,
      ready ? tb('camera', 'Save a screenshot', () => screenshot(d)) : null,
      d.kind === 'usb' && ready ? tb('wifi', 'Switch to Wi-Fi debugging (adb tcpip), then connect over the network', () => act('adb.tcpip', { serial: d.serial, port: Number(F.port) || 5555 }, 120000), { disabled: busy }) : null,
      d.kind === 'wifi' ? tb('unlink', 'Disconnect', () => act('adb.disconnect', { serial: d.serial }), { disabled: busy }) : null
    )
  )
}

function devicesPanel(s: MauiState): Child[] {
  const target = ctx.prefs()?.androidDevice ?? ''
  const runningAvds = new Map(s.devices.filter((d) => d.avd).map((d) => [d.avd!, d]))
  return [
    section(`Android devices (${s.devices.length})`, tb('refresh', 'List the devices again', () => act('maui.devices', {}), { disabled: !!s.busy })),
    s.devices.length
      ? h(
          'table',
          { class: 'grid' },
          h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '160px' } }), h('col', { style: { width: '140px' } }), h('col', { style: { width: '88px' } }), h('col'), h('col', { style: { width: '150px' } })),
          h('thead', null, h('tr', null, h('th'), h('th', null, 'Device'), h('th', null, 'Serial'), h('th', null, 'Connection'), h('th', null, 'Android'), h('th'))),
          h('tbody', null, s.devices.map((d) => deviceRow(d, target)))
        )
      : h('div', { class: 'note' }, 'No device. Plug in a phone with USB debugging on (Settings → Developer options), start an emulator, or pair one over Wi-Fi below.'),
    section(`Emulators (${s.avds.length})`),
    s.emulator
      ? s.avds.length
        ? h(
            'table',
            { class: 'grid' },
            h('colgroup', null, h('col', { style: { width: '26px' } }), h('col', { style: { width: '220px' } }), h('col'), h('col', { style: { width: '230px' } })),
            h(
              'tbody',
              null,
              s.avds.map((avd) => {
                const running = runningAvds.get(avd)
                const value = `avd:${avd}`
                return h(
                  'tr',
                  { class: target === value || (running && target === running.serial) ? 'sel' : '' },
                  h('td', { class: 'ic-cell' }, ic('emulator')),
                  h('td', null, avd.replace(/_/g, ' ')),
                  h('td', { class: 'muted' }, running ? `running as ${running.serial}` : 'not running'),
                  h(
                    'td',
                    { class: 'actions-cell' },
                    running ? null : tb('play', `Start ${avd}`, () => act('maui.emulator', { avd }), { label: 'Start' }),
                    running ? null : tb('restart', `Start ${avd} without its snapshot (cold boot)`, () => act('maui.emulator', { avd, cold: true }), { label: 'Cold boot' }),
                    target === value || (running && target === running.serial) ? null : tb('check', 'Deploy MAUI apps to this emulator (started when needed)', () => setDevice('android', value), { label: 'Use' })
                  )
                )
              })
            )
          )
        : h('div', { class: 'note' }, 'No virtual devices yet. Create one with the Device Manager of Android Studio or Visual Studio.')
      : h('div', { class: 'note' }, 'The Android SDK has no emulator package. Install it with the SDK Manager to run emulators here.')
  ]
}

function modeTab(mode: Mode, iconName: string, label: string, title: string): HTMLButtonElement {
  return tb(iconName, title, () => ((F.mode = mode), ctx.redraw()), { label, on: F.mode === mode })
}

function qrPanel(s: MauiState): Child[] {
  const qr = s.qr
  if (!qr || qr.status === 'expired' || (qr.status === 'failed' && !qr.message))
    return [
      h('div', { class: 'note' }, 'Android 11 or newer. Show a code, then on the phone open Settings → Developer options → Wireless debugging → Pair device with QR code, and scan it. The phone must be on the same network as this computer.'),
      qr?.message ? h('div', { class: 'note warn' }, qr.message) : null,
      h('div', { class: 'form-row' }, tb('qr', 'Show a pairing QR code', () => act('adb.qrStart'), { label: qr ? 'Show a new code' : 'Show QR code' }))
    ]
  const statusText: Record<QrPairing['status'], string> = {
    waiting: 'Waiting for the phone to scan the code…',
    pairing: 'Pairing…',
    connecting: 'Paired. Connecting…',
    done: 'Paired and connected.',
    failed: 'Pairing failed.',
    expired: 'The code expired.'
  }
  return [
    h(
      'div',
      { class: 'qr-wrap' },
      qrSvg(qr.text),
      h(
        'div',
        { class: 'qr-steps' },
        h('ol', null, h('li', null, 'On the phone: Settings → Developer options → ', h('b', null, 'Wireless debugging'), ' (turn it on).'), h('li', null, 'Tap ', h('b', null, 'Pair device with QR code'), '.'), h('li', null, 'Scan this code. Orca Dot Net pairs and connects by itself.')),
        h('div', { class: `note inline-ic ${qr.status === 'failed' ? 'err' : ''}` }, ic(qr.status === 'done' ? 'check' : qr.status === 'failed' ? 'error' : 'running'), statusText[qr.status], qr.message && qr.status !== 'waiting' ? ` ${qr.message}` : ''),
        h('div', { class: 'note' }, 'Nothing happens after scanning? adb finds the phone through mDNS: allow adb through the firewall on private networks, or use a pairing code.'),
        h(
          'div',
          { class: 'form-row' },
          tb('refresh', 'Show a new code', () => act('adb.qrStart'), { label: 'New code' }),
          qr.status === 'done' ? null : tb('close', 'Stop waiting', () => act('adb.qrCancel'), { label: 'Cancel' })
        )
      )
    )
  ]
}

function codePanel(s: MauiState): Child[] {
  const offers = s.mdns?.services.filter((x) => x.type === 'pairing') ?? []
  return [
    h('div', { class: 'note' }, 'Android 11 or newer. On the phone open Wireless debugging → ', h('b', null, 'Pair device with pairing code'), ', then enter the IP address and port and the six-digit code it shows.'),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'IP address & port'),
      field({ value: F.pairEndpoint, set: (v) => (F.pairEndpoint = v), placeholder: '192.168.1.20:37099', focus: 'pair-endpoint', width: '170px' }),
      h('span', { class: 'label' }, 'Code'),
      field({ value: F.pairCode, set: (v) => (F.pairCode = v.replace(/\D/g, '').slice(0, 6)), placeholder: '123456', focus: 'pair-code', width: '80px', onEnter: pair }),
      tb('link', 'adb pair', pair, { label: 'Pair', disabled: !!s.busy || !F.pairEndpoint.trim() || F.pairCode.length !== 6 })
    ),
    offers.length
      ? h(
          'div',
          { class: 'form-row' },
          h('span', { class: 'label' }, 'Offering to pair:'),
          offers.map((o) => tb('device', `Use ${o.address} (${o.name})`, () => ((F.pairEndpoint = o.address), ctx.redraw()), { label: o.address }))
        )
      : null
  ]
}

function connectPanel(s: MauiState): Child[] {
  const prefs = ctx.prefs()
  const connected = new Set(s.devices.filter((d) => d.kind === 'wifi').map((d) => d.serial.toLowerCase()))
  const services = s.mdns?.services.filter((x) => x.type === 'connect' || x.type === 'legacy') ?? []
  return [
    h('div', { class: 'note' }, 'A paired phone (Android 11+) shows its address under Wireless debugging → IP address & port; the port changes each time Wireless debugging is turned on. Devices switched with adb tcpip listen on 5555.'),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Address'),
      field({ value: F.connectEndpoint, set: (v) => (F.connectEndpoint = v), placeholder: '192.168.1.20:41235', focus: 'connect-endpoint', width: '200px', onEnter: () => connect() }),
      tb('link', 'adb connect', () => connect(), { label: 'Connect', disabled: !!s.busy || !F.connectEndpoint.trim() })
    ),
    services.length
      ? [
          section('On the network'),
          h(
            'table',
            { class: 'grid' },
            h(
              'tbody',
              null,
              services.map((x) =>
                h(
                  'tr',
                  null,
                  h('td', { class: 'ic-cell' }, ic('wifi')),
                  h('td', null, x.name),
                  h('td', { class: 'muted' }, x.address),
                  h('td', { class: 'actions-cell' }, connected.has(x.address.toLowerCase()) || [...connected].some((c) => c.startsWith(x.name.toLowerCase())) ? h('span', { class: 'muted' }, 'connected') : tb('link', `Connect to ${x.address}`, () => connect(x.address), { label: 'Connect', disabled: !!s.busy }))
                )
              )
            )
          )
        ]
      : null,
    prefs?.adbRecent.length
      ? [
          section('Recent'),
          h(
            'table',
            { class: 'grid' },
            h(
              'tbody',
              null,
              prefs.adbRecent.map((e) =>
                h(
                  'tr',
                  null,
                  h('td', { class: 'ic-cell' }, ic('wifi')),
                  h('td', null, e),
                  h('td', { class: 'muted' }, connected.has(e.toLowerCase()) ? 'connected' : ''),
                  h(
                    'td',
                    { class: 'actions-cell' },
                    connected.has(e.toLowerCase())
                      ? tb('unlink', `Disconnect ${e}`, () => act('adb.disconnect', { serial: e }), { label: 'Disconnect' })
                      : tb('link', `Connect to ${e}`, () => connect(e), { label: 'Connect', disabled: !!s.busy }),
                    tb('close', 'Forget', () => forget(e))
                  )
                )
              )
            )
          )
        ]
      : null
  ]
}

function usbPanel(s: MauiState): Child[] {
  const usb = s.devices.filter((d) => d.kind === 'usb' && d.state === 'device')
  return [
    h('div', { class: 'note' }, 'For Android 10 and older (works on newer ones too): with the phone on a USB cable and on the same Wi-Fi as this computer, Orca Dot Net reads its Wi-Fi address, runs adb tcpip, and connects to it. Then unplug the cable. Wi-Fi debugging stays on until the phone restarts.'),
    h(
      'div',
      { class: 'form-row' },
      h('span', { class: 'label' }, 'Port'),
      field({ value: F.port, set: (v) => (F.port = v.replace(/\D/g, '').slice(0, 5)), focus: 'tcpip-port', width: '60px' }),
      usb.length
        ? usb.map((d) => tb('wifi', `Switch ${deviceName(d)} to Wi-Fi debugging`, () => act('adb.tcpip', { serial: d.serial, port: Number(F.port) || 5555 }, 120000), { label: `Switch ${deviceName(d)} to Wi-Fi`, disabled: !!s.busy }))
        : h('span', { class: 'note' }, 'Plug in a phone with USB debugging on first.')
    )
  ]
}

function wirelessPanel(s: MauiState): Child[] {
  const body = F.mode === 'qr' ? qrPanel(s) : F.mode === 'code' ? codePanel(s) : F.mode === 'connect' ? connectPanel(s) : usbPanel(s)
  return [
    section(
      'Wireless debugging',
      s.mdns ? h('span', { class: 'muted', title: s.mdns.error ?? '' }, s.mdns.available ? `mDNS on · ${s.mdns.services.length} service${s.mdns.services.length === 1 ? '' : 's'} seen` : 'mDNS discovery unavailable') : null
    ),
    h(
      'div',
      { class: 'form-row' },
      modeTab('qr', 'qr', 'QR code', 'Pair with a QR code (Android 11+)'),
      modeTab('code', 'key', 'Pairing code', 'Pair with a six-digit code (Android 11+)'),
      modeTab('connect', 'link', 'Connect', 'Connect to a paired or tcpip device by address'),
      modeTab('usb', 'usb', 'USB → Wi-Fi', 'Switch a USB device to Wi-Fi debugging (adb tcpip)')
    ),
    body
  ]
}

function applePanel(s: MauiState): Child[] {
  if (s.os !== 'darwin') return []
  const target = ctx.prefs()?.appleDevice ?? ''
  return [
    section(`iOS simulators (${s.apple.length})`),
    s.apple.length
      ? h(
          'table',
          { class: 'grid' },
          h(
            'tbody',
            null,
            s.apple.map((d) =>
              h(
                'tr',
                { class: target === d.udid ? 'sel' : '' },
                h('td', { class: 'ic-cell' }, ic('apple')),
                h('td', null, d.name),
                h('td', { class: 'muted' }, `${d.runtime}${d.state === 'Booted' ? ' · booted' : ''}`),
                h('td', { class: 'actions-cell' }, target === d.udid ? null : tb('check', 'Run iOS apps on this simulator', () => setDevice('ios', d.udid), { label: 'Use' }))
              )
            )
          )
        )
      : h('div', { class: 'note' }, 'No simulators: install an iOS runtime in Xcode → Settings → Platforms.')
  ]
}

export const mauiTool: ToolModule = {
  id: 'maui',
  label: 'Devices',
  title: 'MAUI Platforms, Devices and Wireless ADB',
  icon: 'device',
  badge() {
    const n = F.state?.devices.filter((d) => d.state === 'device').length ?? 0
    return n ? { count: n, tone: 'blue' } : null
  },
  onShow() {
    if (!F.loading) void load()
  },
  render() {
    const s = F.state
    const bar = h(
      'div',
      { class: 'subbar' },
      tb('refresh', 'Look for the SDK, emulators and devices again', () => load(true), { disabled: F.loading || !!s?.busy }),
      confirmTb('adb-restart', 'restart', 'Restart the adb server (adb kill-server): fixes devices stuck offline', 'Restart adb', () => act('adb.restart', {}, 60000), { disabled: !s?.adb?.path || !!s?.busy }),
      tb('output-pane', 'adb commands in the Output window', () => ctx.showOutput(MAUI_SOURCE)),
      sep(),
      s?.adb?.path ? h('span', { class: 'note', title: s.adb.path }, `adb ${s.adb.version ?? ''}${s.sdk.path ? ` · SDK ${s.sdk.path}${s.sdk.source ? ` (${s.sdk.source})` : ''}` : ' (on PATH)'}`) : null
    )
    if (!s) return [bar, empty(F.loading ? 'Looking for the Android SDK and devices…' : '')]
    const tools = s.adb?.error
      ? [h('div', { class: 'note err inline-ic' }, ic('error'), s.adb.error), h('div', { class: 'note' }, 'Set the folder in Settings → Plugins → Orca Dot Net → Android SDK folder, then press ⟳.')]
      : null
    return [
      bar,
      s.busy ? h('div', { class: 'busy' }, h('span', { class: 'bar' }), s.busy) : null,
      s.message ? h('div', { class: `note inline-ic ${s.message.ok ? '' : 'err'}` }, ic(s.message.ok ? 'check' : 'error'), s.message.text) : null,
      s.error ? h('div', { class: 'note err' }, s.error) : null,
      h(
        'div',
        { class: 'body', dataset: { scroll: 'maui' } },
        runPanel(s),
        tools ?? [devicesPanel(s), wirelessPanel(s)],
        applePanel(s),
        h('div', { class: 'form-row' }, s.adb?.path ? tb('copy', 'Copy the adb path', () => copy(s.adb!.path!), { label: 'Copy adb path' }) : null)
      )
    ]
  }
}
