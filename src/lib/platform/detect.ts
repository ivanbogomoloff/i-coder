/** True inside the Tauri webview. The runtime injects this before app scripts. */
export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
