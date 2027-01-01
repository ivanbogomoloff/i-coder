import { loadHandleValue, saveHandleValue } from '../fs/idb';

const STORE_KEY = 'sshKnownHosts';

export type KnownHostMap = Record<string, string>;

export function knownHostKey(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`;
}

export function normalizeKnownHosts(raw: unknown): KnownHostMap {
  if (!raw || typeof raw !== 'object') return {};
  const hosts = (raw as { hosts?: unknown }).hosts;
  if (!hosts || typeof hosts !== 'object') return {};
  const out: KnownHostMap = {};
  for (const [key, value] of Object.entries(hosts as Record<string, unknown>)) {
    if (typeof value === 'string' && value && key) out[key] = value;
  }
  return out;
}

export async function loadKnownHosts(): Promise<KnownHostMap> {
  return normalizeKnownHosts(await loadHandleValue(STORE_KEY));
}

export async function saveKnownHost(host: string, port: number, fingerprint: string): Promise<void> {
  const hosts = await loadKnownHosts();
  hosts[knownHostKey(host, port)] = fingerprint;
  await saveHandleValue(STORE_KEY, { hosts });
}

export async function knownFingerprint(host: string, port: number): Promise<string | null> {
  const hosts = await loadKnownHosts();
  return hosts[knownHostKey(host, port)] ?? null;
}
