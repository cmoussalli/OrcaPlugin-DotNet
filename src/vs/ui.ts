// Small building blocks shared by the panel and its tool windows.
import { ctx } from './ctx'
import { h, type Child } from './dom'
import { icon } from './icons'

export const ic = (name: string, cls = ''): SVGSVGElement => icon(name, cls)

export function tb(
  iconName: string | (() => Element) | null,
  title: string,
  action: () => unknown,
  opts: { label?: Child; disabled?: boolean; on?: boolean; cls?: string; key?: string } = {}
): HTMLButtonElement {
  return h(
    'button',
    {
      class: `tb ${opts.on ? 'on' : ''} ${opts.cls ?? ''}`,
      title: opts.key ? `${title} (${opts.key})` : title,
      'aria-label': title,
      'aria-pressed': opts.on === undefined ? null : String(opts.on),
      disabled: !!opts.disabled,
      onClick: (e: MouseEvent) => {
        e.stopPropagation()
        void action()
      }
    },
    iconName ? (typeof iconName === 'string' ? ic(iconName) : iconName()) : null,
    opts.label ?? null
  )
}

export const sep = (): HTMLDivElement => h('div', { class: 'sep' })

export const section = (label: Child, ...extra: Child[]): HTMLDivElement =>
  h('div', { class: 'section' }, label, h('span', { class: 'rule' }), ...extra)

export const empty = (...content: Child[]): HTMLDivElement => h('div', { class: 'empty' }, ...content)

/** A text input bound to a getter and setter; Enter runs `onEnter`. */
export function field(opts: {
  value: string
  set: (v: string) => void
  placeholder?: string
  focus: string
  cls?: string
  width?: string
  type?: string
  onEnter?: () => unknown
  redraw?: boolean
}): HTMLInputElement {
  return h('input', {
    class: opts.cls ?? 'combo',
    type: opts.type ?? 'text',
    placeholder: opts.placeholder ?? '',
    value: opts.value,
    spellcheck: 'false',
    style: opts.width ? { width: opts.width } : undefined,
    dataset: { focus: opts.focus },
    onInput: (e: Event) => {
      opts.set((e.target as HTMLInputElement).value)
      if (opts.redraw) ctx.redraw()
    },
    onKeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' && opts.onEnter) {
        e.preventDefault()
        void opts.onEnter()
      }
    }
  })
}

export function select(opts: {
  value: string
  options: { value: string; label: string; disabled?: boolean }[]
  onChange: (v: string) => unknown
  title?: string
  disabled?: boolean
  width?: string
}): HTMLSelectElement {
  return h(
    'select',
    {
      class: 'combo',
      title: opts.title ?? '',
      disabled: !!opts.disabled,
      style: opts.width ? { maxWidth: opts.width } : undefined,
      onChange: (e: Event) => void opts.onChange((e.target as HTMLSelectElement).value)
    },
    opts.options.map((o) => h('option', { value: o.value, selected: o.value === opts.value, disabled: !!o.disabled }, o.label))
  )
}

export function checkbox(label: string, checked: boolean, onChange: (v: boolean) => unknown, title = ''): HTMLLabelElement {
  return h(
    'label',
    { class: 'check-label', title },
    h('input', { type: 'checkbox', checked, onChange: (e: Event) => void onChange((e.target as HTMLInputElement).checked) }),
    label
  )
}

// A two-step button for actions that are hard to undo: the first click arms it for a few
// seconds ("Confirm?"), the second runs it. No modal dialogs in the panel.
let armed: { key: string; until: number } | null = null

export function confirmTb(
  key: string,
  iconName: string,
  title: string,
  label: string,
  action: () => unknown,
  opts: { disabled?: boolean } = {}
): HTMLButtonElement {
  const isArmed = !!armed && armed.key === key && armed.until > Date.now()
  return tb(
    iconName,
    isArmed ? `${title}: click again to confirm` : title,
    () => {
      if (armed && armed.key === key && armed.until > Date.now()) {
        armed = null
        ctx.redraw()
        return action()
      }
      armed = { key, until: Date.now() + 4000 }
      ctx.redraw()
      setTimeout(() => ctx.redraw(), 4100)
    },
    { label: isArmed ? 'Confirm?' : label, disabled: opts.disabled, cls: isArmed ? 'armed' : '' }
  )
}

/** A horizontal meter for a 0..1 rate. */
export function meter(rate: number, title = ''): HTMLSpanElement {
  const pct = Math.round(rate * 1000) / 10
  const tone = rate >= 0.8 ? 'good' : rate >= 0.5 ? 'ok' : 'low'
  return h('span', { class: `meter ${tone}`, title: title || `${pct}%` }, h('span', { class: 'fill', style: { width: `${Math.min(100, pct)}%` } }))
}

export const pct = (rate: number): string => `${(Math.round(rate * 1000) / 10).toFixed(1)}%`

export function kv(rows: [string, Child][]): HTMLDivElement {
  return h('div', { class: 'kv' }, rows.flatMap(([k, v]) => [h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)]))
}

/** Pretty-prints JSON text; anything else comes back as it was. */
export function pretty(text: string): string {
  const t = text.trim()
  if (!(t.startsWith('{') || t.startsWith('['))) return text
  try {
    return JSON.stringify(JSON.parse(t), null, 2)
  } catch {
    return text
  }
}

export function relTime(at: number | null): string {
  if (!at) return 'never'
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const hrs = Math.round(m / 60)
  return hrs < 24 ? `${hrs} h ago` : new Date(at).toLocaleDateString()
}
