import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { loadHandleValue, saveHandleValue } from '../fs/idb';
import { isDesktop } from '../platform/detect';
import { normalizeRelPath } from './paths';
import type { SshAuth, SshConnection, SshProtocol } from './types';

export type { SshAuth, SshConnection, SshProtocol } from './types';

export const sshConnections = writable<SshConnection[]>([]);

function prefsKey(projectKey: string): string {
  return `sshConnections:${projectKey}`;
}

function isProtocol(value: unknown): value is SshProtocol {
  return value === 'ssh' || value === 'sftp';
}

function isAuth(value: unknown): value is SshAuth {
  return value === 'password' || value === 'key';
}

function safeRel(value: unknown): string | null {
  if (typeof value !== 'string') return '';
  try {
    return normalizeRelPath(value);
  } catch {
    return null;
  }
}

export function normalizeSshConnections(raw: unknown): SshConnection[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { connections?: unknown }).connections;
  if (!Array.isArray(list)) return [];
  const out: SshConnection[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id : '';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const host = typeof row.host === 'string' ? row.host.trim() : '';
    const user = typeof row.user === 'string' ? row.user.trim() : '';
    const password = typeof row.password === 'string' ? row.password : '';
    const keyPath = typeof row.keyPath === 'string' ? row.keyPath.trim() : '';
    const passphrase = typeof row.passphrase === 'string' ? row.passphrase : '';
    const remoteRoot = typeof row.remoteRoot === 'string' ? row.remoteRoot.trim() : '';
    const port = Number(row.port);
    const localRoot = safeRel(row.localRoot ?? '');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || seen.has(id)) continue;
    if (!isProtocol(row.protocol) || !isAuth(row.auth) || !name || !host || !user || !remoteRoot) continue;
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (localRoot == null) continue;
    if (row.auth === 'key' && !keyPath) continue;
    seen.add(id);
    out.push({
      id,
      name,
      protocol: row.protocol,
      host,
      port,
      user,
      auth: row.auth,
      password,
      keyPath,
      passphrase,
      remoteRoot,
      mappingEnabled: row.mappingEnabled === true,
      localRoot,
    });
  }
  return out;
}

export function copySshConnectionName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = tr('modules.ssh.copyName', { name });
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(tr('modules.ssh.copyNameN', { name, n }))) n += 1;
  return tr('modules.ssh.copyNameN', { name, n });
}

export function defaultSshPort(): number {
  return 22;
}

export function sshConfigOf(conn: SshConnection) {
  return {
    protocol: conn.protocol,
    host: conn.host,
    port: conn.port,
    user: conn.user,
    auth: conn.auth,
    password: conn.password,
    keyPath: conn.keyPath,
    passphrase: conn.passphrase,
    remoteRoot: conn.remoteRoot,
  };
}

export async function loadSshConnections(projectKey: string): Promise<SshConnection[]> {
  const raw = await loadHandleValue(prefsKey(projectKey));
  const connections = normalizeSshConnections(raw);
  sshConnections.set(connections);
  return connections;
}

export async function saveSshConnections(projectKey: string, connections: SshConnection[]): Promise<void> {
  const next = normalizeSshConnections({ connections });
  await saveHandleValue(prefsKey(projectKey), { connections: next });
  sshConnections.set(next);
}

export function mappedSshConnections(list: SshConnection[] = get(sshConnections)): SshConnection[] {
  return list.filter((conn) => conn.mappingEnabled);
}

export function resetSshConnections(): void {
  const ids = get(sshConnections).map((conn) => conn.id);
  sshConnections.set([]);
  if (!isDesktop() || ids.length === 0) return;
  void import('./api').then((mod) => {
    for (const id of ids) void mod.sshClose(id);
  });
}
