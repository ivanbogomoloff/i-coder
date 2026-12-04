/**
 * Desktop-only wrappers over the Rust LSP commands (`client/src-tauri/src/lsp.rs`).
 * The webview never sends a binary path to run: it sends a registry key (language or runtime)
 * and Rust resolves the executable from its own registry.
 */
import { isDesktop } from '../platform/detect';

export type LspProbeResult = {
  ok: boolean;
  version: string;
  error: string;
};

/** A binary found in PATH by `lsp_detect`. `version` is empty when the server has no `--version`. */
export type LspCandidate = {
  path: string;
  version: string;
};

/** What the Rust registry holds for a key after install, pick, or probe. */
export type LspRegistryEntry = {
  key: string;
  path: string;
  version: string;
  /** Runtime key (`runtime:node`) the executable runs through, or null for a native binary. */
  runtime: string | null;
};

export type LspInstallArtifact = {
  /** Registry key: language id (`go`) or runtime (`runtime:node`). */
  key: string;
  version: string;
  /** Absolute download URL (backend `/api/v1/lsp/artifacts/{id}`). */
  url: string;
  /** `tar.gz`, `zip` or `file`. Rust falls back to the URL extension when it is missing. */
  format?: 'tar.gz' | 'zip' | 'file';
  sha256: string;
  size: number;
  /** Executable path inside the unpacked artifact (or the file itself for a single binary). */
  command: string;
  args: string[];
  /** Runtime registry key the executable needs, e.g. `runtime:node`. */
  runtime: string | null;
};

export type LspInstallProgress = { key: string; received: number; total: number };

export type LspInstallResult = { key: string; version: string; path: string };

function ensureDesktop(): void {
  if (!isDesktop()) throw new Error('Доступно только в десктопной версии');
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  ensureDesktop();
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

/** `darwin-arm64`, `linux-x64`, `windows-x64`, … Used to pick the right artifact in the manifest. */
export function lspPlatform(): Promise<string> {
  return call<string>('lsp_platform', {});
}

/** Binaries found in PATH (including the login-shell PATH on macOS) for the key. */
export function lspDetect(key: string): Promise<LspCandidate[]> {
  return call<LspCandidate[]>('lsp_detect', { key });
}

/** Current registry entry for a key (installed artifact, picked or probed binary), or null. */
export function lspRegistryGet(key: string): Promise<LspRegistryEntry | null> {
  return call<LspRegistryEntry | null>('lsp_registry_get', { key });
}

/** Native file dialog. Rust remembers the picked path until `lspProbe` accepts it. */
export function lspPickBinary(key: string): Promise<string | null> {
  return call<string | null>('lsp_pick_binary', { key });
}

/**
 * Self-check: starts the binary and runs `initialize`/`shutdown` (or `--version` for runtimes).
 * On success Rust stores the binary as the registry entry for `key`.
 */
export function lspProbe(key: string, path: string): Promise<LspProbeResult> {
  return call<LspProbeResult>('lsp_probe', { key, path });
}

export function lspInstall(artifact: LspInstallArtifact): Promise<LspInstallResult> {
  return call<LspInstallResult>('lsp_install', { artifact });
}

export async function lspListenInstallProgress(
  onProgress: (event: LspInstallProgress) => void,
): Promise<() => void> {
  ensureDesktop();
  const { listen } = await import('@tauri-apps/api/event');
  return listen<LspInstallProgress>('lsp-install-progress', (event) => onProgress(event.payload));
}

export function lspInstallCancel(key: string): Promise<void> {
  return call<void>('lsp_install_cancel', { key });
}

export function lspUninstall(key: string): Promise<void> {
  return call<void>('lsp_uninstall', { key });
}

/** Starts the registry server for `lang` with `root` as cwd. Returns the session id (same as `lang`). */
export function lspStart(lang: string, root: string): Promise<string> {
  return call<string>('lsp_start', { lang, root });
}

export function lspSend(id: string, body: string): Promise<void> {
  return call<void>('lsp_send', { id, body });
}

export function lspStop(id: string): Promise<void> {
  return call<void>('lsp_stop', { id });
}
