import { isDesktop } from '../platform/detect';
import type { ChatMode } from '../types';

/** Facts collected once when a desktop project opens or reloads. */
export type HostEnvironment = {
  os: string;
  arch: string;
  shell: string;
  installedCli: string[];
  uid?: number | null;
  gid?: number | null;
};

/** Host facts plus the date frozen for this chat session. */
export type HostEnvironmentPrompt = HostEnvironment & { date: string };

const PROMPT_MODES = new Set<ChatMode>(['plan', 'agent', 'terminal', 'general']);

let cache: HostEnvironment | null = null;
let pending: Promise<HostEnvironment | null> | null = null;
let generation = 0;

export function localDateYmd(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function hostEnvironmentApplies(
  mode: ChatMode,
  special?: {
    conflictResolve?: boolean;
    explainDiff?: boolean;
    httpClient?: { path: string } | null;
    dbClient?: { name: string } | null;
  },
): boolean {
  if (!PROMPT_MODES.has(mode)) return false;
  if (special?.conflictResolve || special?.explainDiff) return false;
  if (special?.httpClient?.path || special?.dbClient?.name) return false;
  return true;
}

export function formatHostEnvironmentBlock(env: HostEnvironmentPrompt): string {
  const lines = [
    '### HOST ENVIRONMENT',
    `- OS: ${env.os}`,
    `- Architecture: ${env.arch}`,
    `- Default shell: ${env.shell}`,
    `- Date: ${env.date}`,
  ];
  if (env.installedCli.length) {
    lines.push(`- Installed CLI: ${env.installedCli.join(', ')}`);
  }
  if (
    env.os === 'linux' &&
    env.installedCli.includes('docker') &&
    env.uid != null &&
    env.gid != null
  ) {
    lines.push(
      `- Docker / Permissions: Host UID=${env.uid}, GID=${env.gid} (use for volume permission mapping / --build-arg when needed)`,
    );
  }
  return lines.join('\n');
}

function normalizeHostEnvironment(raw: unknown): HostEnvironment | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<HostEnvironment>;
  if (typeof value.os !== 'string' || !value.os) return null;
  if (typeof value.arch !== 'string' || !value.arch) return null;
  if (typeof value.shell !== 'string' || !value.shell) return null;
  const installedCli = Array.isArray(value.installedCli)
    ? value.installedCli.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
  const uid = typeof value.uid === 'number' && Number.isFinite(value.uid) ? value.uid : undefined;
  const gid = typeof value.gid === 'number' && Number.isFinite(value.gid) ? value.gid : undefined;
  return {
    os: value.os,
    arch: value.arch,
    shell: value.shell,
    installedCli,
    ...(uid != null ? { uid } : {}),
    ...(gid != null ? { gid } : {}),
  };
}

/** Collect host facts again. Called when a project opens or reloads. */
export function refreshHostEnvironment(): Promise<HostEnvironment | null> {
  if (!isDesktop()) {
    cache = null;
    pending = null;
    return Promise.resolve(null);
  }
  const gen = ++generation;
  pending = (async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const raw = await invoke<unknown>('host_environment');
      const env = normalizeHostEnvironment(raw);
      if (gen !== generation) return cache;
      cache = env;
      return cache;
    } catch {
      if (gen === generation) cache = null;
      return null;
    } finally {
      if (gen === generation) pending = null;
    }
  })();
  return pending;
}

export function peekHostEnvironment(): HostEnvironment | null {
  return cache;
}

/** Read the cached snapshot. Starts a collect if the project open has not finished yet. */
export async function readHostEnvironment(): Promise<HostEnvironment | null> {
  if (!isDesktop()) return null;
  if (pending) return pending;
  if (cache) return cache;
  return refreshHostEnvironment();
}

export function resetHostEnvironmentCache(): void {
  cache = null;
  pending = null;
  generation += 1;
}

/** Freeze the session date on the first chat send, then reuse it. */
export async function freezeSessionPromptDate(sessionId: string): Promise<string> {
  const { readSessionPromptDate, writeSessionPromptDate } = await import('../stores/chat-sessions');
  const existing = readSessionPromptDate(sessionId);
  if (existing) return existing;
  const date = localDateYmd();
  writeSessionPromptDate(sessionId, date);
  return date;
}

export function peekSessionPromptDate(sessionDate?: string | null): string {
  return sessionDate && /^\d{4}-\d{2}-\d{2}$/.test(sessionDate) ? sessionDate : localDateYmd();
}

export async function hostEnvironmentForPrompt(
  sessionId: string,
  mode: ChatMode,
  special?: {
    conflictResolve?: boolean;
    explainDiff?: boolean;
    httpClient?: { path: string } | null;
    dbClient?: { name: string } | null;
  },
): Promise<HostEnvironmentPrompt | null> {
  if (!isDesktop() || !hostEnvironmentApplies(mode, special)) return null;
  const host = await readHostEnvironment();
  if (!host) return null;
  return { ...host, date: await freezeSessionPromptDate(sessionId) };
}

export function peekHostEnvironmentForPrompt(
  mode: ChatMode,
  sessionDate?: string | null,
  special?: {
    conflictResolve?: boolean;
    explainDiff?: boolean;
    httpClient?: { path: string } | null;
    dbClient?: { name: string } | null;
  },
): HostEnvironmentPrompt | null {
  if (!isDesktop() || !hostEnvironmentApplies(mode, special)) return null;
  const host = peekHostEnvironment();
  if (!host) return null;
  return { ...host, date: peekSessionPromptDate(sessionDate) };
}
