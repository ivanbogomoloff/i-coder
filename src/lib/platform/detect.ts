/** True inside the Tauri webview. The runtime injects this before app scripts. */
export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** True on Windows, including the desktop webview. */
export function isWindows(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent);
}

/**
 * Enter for a command written into the desktop PTY.
 * Windows PowerShell submits a line on CR; LF leaves the continuation prompt `>>`.
 */
export function terminalEnter(): '\n' | '\r' {
  return isWindows() ? '\r' : '\n';
}
