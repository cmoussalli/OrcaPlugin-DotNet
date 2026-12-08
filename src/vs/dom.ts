// A tiny element builder. Text always goes in as text nodes, never as HTML, so log lines and
// file paths cannot inject markup. Styles are set through CSSOM (allowed by strict CSPs).
export type Child = Node | string | number | null | undefined | false | Child[]
type Handler = (event: never) => unknown
export type Props = {
  class?: string | false | null
  title?: string
  style?: Partial<CSSStyleDeclaration>
  dataset?: Record<string, string>
  [attr: string]: unknown
}

export function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    if (Array.isArray(child)) append(parent, child)
    else parent.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)))
  }
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (props)
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue
      if (key === 'class') el.className = String(value)
      else if (key === 'style') Object.assign(el.style, value)
      else if (key === 'dataset') Object.assign(el.dataset, value)
      else if (key.startsWith('on') && typeof value === 'function')
        el.addEventListener(key.slice(2).toLowerCase(), value as unknown as EventListener)
      else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'tabIndex')
        (el as unknown as Record<string, unknown>)[key] = value
      else if (value === true) el.setAttribute(key, '')
      else el.setAttribute(key, String(value))
    }
  append(el, children)
  return el
}

export type { Handler }
