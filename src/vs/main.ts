// Entry of the Orca Dot Net panel (an HTML panel: Orca wraps this module in a page).
// Outside Orca (a browser preview), a mock bridge with sample data stands in for the worker.
import { mount } from './app'

async function boot(): Promise<void> {
  if (typeof globalThis.orca === 'undefined') {
    const { installMock } = await import('./mock')
    installMock()
  }
  mount(document.body)
}

void boot()
