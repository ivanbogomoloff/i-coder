/** Stand-in for `@tauri-apps/*` in the web Vite build so those packages stay out of `dist`. */

export class Channel<T = unknown> {
  constructor(_onmessage?: (response: T) => void) {}
  onmessage: ((response: T) => void) | null = null;
}

export function invoke(): Promise<never> {
  return Promise.reject(new Error('Tauri недоступен в веб-сборке'));
}

export function open(): Promise<null> {
  return Promise.resolve(null);
}

function unsupported(): Promise<never> {
  return Promise.reject(new Error('Tauri недоступен в веб-сборке'));
}

export const readTextFile = unsupported;
export const writeTextFile = unsupported;
export const readFile = unsupported;
export const writeFile = unsupported;
export const readDir = unsupported;
export const mkdir = unsupported;
export const remove = unsupported;
export const rename = unsupported;
export const copyFile = unsupported;
export const exists = unsupported;
export const stat = unsupported;
export const startAccessingSecurityScopedResource = unsupported;

export const BaseDirectory = {};
export const transformCallback = unsupported;
export const addPluginListener = unsupported;
export const convertFileSrc = unsupported;
export const isTauri = () => false;
export const openUrl = unsupported;
export function onOpenUrl(): Promise<() => void> {
  return Promise.resolve(() => {});
}
export function getCurrent(): Promise<string[] | null> {
  return Promise.resolve(null);
}
export function listen(): Promise<() => void> {
  return Promise.resolve(() => {});
}
