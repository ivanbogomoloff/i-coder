import '@icoder/product-entry'
import { mount } from 'svelte'
import './app.css'
import { isDesktop } from './lib/platform/detect'
import { hydrateDesktopLocalStore } from './lib/platform/local-store'

function keepsNativeContextMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  // Read-only CodeMirror (diff): системное «Копировать».
  if (target.closest('.cm-content[aria-readonly="true"]')) return true
  const editable = target.closest('input, textarea, select, [contenteditable="true"]')
  if (!editable || editable.closest('.cm-editor')) return false
  return true
}

if (isDesktop()) {
  document.documentElement.classList.add('desktop-app')
  document.addEventListener('contextmenu', (event) => {
    if (keepsNativeContextMenu(event.target)) return
    event.preventDefault()
  })
}

async function boot() {
  if (isDesktop()) {
    try {
      await hydrateDesktopLocalStore()
    } catch (error) {
      console.error('Failed to load desktop local storage', error)
    }
  }
  const { default: App } = await import('./App.svelte')
  const mounted = mount(App, {
    target: document.getElementById('app')!,
  })
  if (isDesktop()) {
    void import('./lib/ide-mcp/bridge').then((m) => m.initIdeMcp())
  }
  return mounted
}

const app = boot()

export default app
