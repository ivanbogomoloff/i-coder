import '@icoder/product-entry'
import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { isDesktop } from './lib/platform/detect'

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

const app = mount(App, {
  target: document.getElementById('app')!,
})

export default app
