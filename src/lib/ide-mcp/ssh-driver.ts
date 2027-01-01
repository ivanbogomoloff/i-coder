import { get } from 'svelte/store';
import { closeFileTab, openFiles } from '../fs/editor';
import { ui } from '../stores/app';
import { currentProjectKey } from '../stores/project-history';
import {
  normalizeSshConnections,
  saveSshConnections,
  sshConnections,
} from '../ssh/connections';
import { sshClose, sshMockRead, sshMockReset, sshMockSeed } from '../ssh/api';
import { forgetRemoteSession } from '../ssh/remote-fs';
import { settleSshHostTrust, sshHostPrompt } from '../ssh/host-trust';
import { remoteTabId } from '../ssh/tab';
import {
  openRemoteTree,
  remoteTreeError,
  remoteTreeStore,
  sshActiveConnectionId,
  sshSidebarOpen,
} from '../ssh/tree';
import type { SshConnection } from '../ssh/types';
import { createId } from '../types';
import { dbSidebarOpen } from '../db/schema-panel';

function asRecord(params: unknown): Record<string, unknown> {
  return params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
}

function str(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  return typeof value === 'string' ? value : '';
}

function requireProjectKey(): string {
  const key = currentProjectKey();
  if (!key) throw new Error('нет ключа проекта');
  return key;
}

function publicConnection(conn: SshConnection) {
  return {
    id: conn.id,
    name: conn.name,
    protocol: conn.protocol,
    host: conn.host,
    port: conn.port,
    user: conn.user,
    auth: conn.auth,
    remoteRoot: conn.remoteRoot,
    mappingEnabled: conn.mappingEnabled,
    localRoot: conn.localRoot,
    keyPath: conn.keyPath,
  };
}

export function sshState() {
  return {
    sidebarOpen: get(sshSidebarOpen),
    activeConnectionId: get(sshActiveConnectionId),
    connections: get(sshConnections).map(publicConnection),
    treeError: get(remoteTreeError),
    hostPrompt: get(sshHostPrompt)
      ? {
          host: get(sshHostPrompt)?.host,
          port: get(sshHostPrompt)?.port,
          fingerprint: get(sshHostPrompt)?.fingerprint,
          changed: get(sshHostPrompt)?.changed,
        }
      : null,
  };
}

export function sshConnectionsList() {
  requireProjectKey();
  return { connections: get(sshConnections).map(publicConnection) };
}

export async function sshConnectionsUpsert(params: unknown) {
  const key = requireProjectKey();
  const raw = asRecord(params).connection;
  if (!raw || typeof raw !== 'object') throw new Error('нужен connection');
  const row = raw as Record<string, unknown>;
  const id = typeof row.id === 'string' && row.id ? row.id : createId();
  const next = normalizeSshConnections({
    connections: [
      {
        ...row,
        id,
        password: typeof row.password === 'string' ? row.password : '',
        keyPath: typeof row.keyPath === 'string' ? row.keyPath : '',
        passphrase: typeof row.passphrase === 'string' ? row.passphrase : '',
        mappingEnabled: row.mappingEnabled === true,
        localRoot: typeof row.localRoot === 'string' ? row.localRoot : '',
      },
    ],
  })[0];
  if (!next) throw new Error('некорректное соединение');
  const list = [...get(sshConnections)];
  const idx = list.findIndex((item) => item.id === next.id);
  if (idx >= 0) list[idx] = next;
  else list.push(next);
  await saveSshConnections(key, list);
  forgetRemoteSession(next.id);
  void sshClose(next.id).catch(() => undefined);
  return sshConnectionsList();
}

export async function sshConnectionsDelete(params: unknown) {
  const key = requireProjectKey();
  const id = str(asRecord(params), 'id');
  if (!id) throw new Error('нужен id');
  for (const file of get(openFiles)) {
    if (file.path.startsWith(`__remote__:${id}:`)) closeFileTab(file.path);
  }
  forgetRemoteSession(id);
  void sshClose(id).catch(() => undefined);
  await saveSshConnections(
    key,
    get(sshConnections).filter((item) => item.id !== id),
  );
  if (get(sshActiveConnectionId) === id) {
    sshActiveConnectionId.set(null);
    remoteTreeStore.set([]);
  }
  return sshConnectionsList();
}

export async function sshSidebar(params: unknown) {
  const p = asRecord(params);
  const open = p.open !== false;
  if (!open) {
    sshSidebarOpen.set(false);
    return sshState();
  }
  ui.update((state) => ({ ...state, leftVisible: true }));
  dbSidebarOpen.set(false);
  sshSidebarOpen.set(true);
  const connectionId = str(p, 'connectionId');
  if (connectionId) {
    const pending = openRemoteTree(connectionId);
    const started = Date.now();
    while (Date.now() - started < 8_000) {
      if (get(sshHostPrompt)) {
        void pending.catch(() => undefined);
        return { ...sshState(), pendingHostTrust: true };
      }
      const done = await Promise.race([
        pending.then(() => 'ok' as const).catch((err: unknown) => err),
        new Promise<'wait'>((resolve) => setTimeout(() => resolve('wait'), 50)),
      ]);
      if (done === 'ok') return sshState();
      if (done !== 'wait') throw done instanceof Error ? done : new Error(String(done));
    }
    await pending;
  }
  return sshState();
}

export function sshHostTrust(params: unknown) {
  const accept = asRecord(params).accept === true;
  if (!get(sshHostPrompt)) throw new Error('нет запроса ключа хоста');
  settleSshHostTrust(accept);
  return { ok: true, accept };
}

export function sshTree() {
  return {
    connectionId: get(sshActiveConnectionId),
    error: get(remoteTreeError),
    nodes: get(remoteTreeStore),
  };
}

export async function sshRemoteCreate(params: unknown) {
  const p = asRecord(params);
  const connectionId = str(p, 'connectionId') || get(sshActiveConnectionId) || '';
  const path = str(p, 'path');
  if (!connectionId || !path) throw new Error('нужны connectionId и path');
  const { remoteFsFor } = await import('../ssh/remote-fs');
  const fs = remoteFsFor(connectionId);
  if (p.kind === 'directory') await fs.createDirectory(path);
  else await fs.createFile(path, str(p, 'content'));
  if (get(sshActiveConnectionId) === connectionId) await openRemoteTree(connectionId);
  return { path: remoteTabId(connectionId, path) };
}

export async function sshRemoteDelete(params: unknown) {
  const p = asRecord(params);
  const connectionId = str(p, 'connectionId') || get(sshActiveConnectionId) || '';
  const path = str(p, 'path');
  if (!connectionId || !path) throw new Error('нужны connectionId и path');
  const { remoteFsFor } = await import('../ssh/remote-fs');
  await remoteFsFor(connectionId).deleteEntry(path, { recursive: true });
  closeFileTab(remoteTabId(connectionId, path));
  if (get(sshActiveConnectionId) === connectionId) await openRemoteTree(connectionId);
  return { ok: true };
}

export async function sshMockSeedFs(params: unknown) {
  const p = asRecord(params);
  if (p.reset === true) await sshMockReset();
  const host = str(p, 'host');
  const port = typeof p.port === 'number' ? p.port : 22;
  if (!host) throw new Error('нужен host');
  const files = Array.isArray(p.files) ? p.files : [];
  await sshMockSeed({
    host,
    port,
    remoteRoot: str(p, 'remoteRoot') || undefined,
    fingerprint: str(p, 'fingerprint') || undefined,
    files: files.map((item) => {
      const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      return {
        path: typeof row.path === 'string' ? row.path : '',
        content: typeof row.content === 'string' ? row.content : '',
        kind: row.kind === 'directory' ? 'directory' : 'file',
      };
    }),
  });
  return { ok: true };
}

export async function sshMockReadFs(params: unknown) {
  const p = asRecord(params);
  const host = str(p, 'host');
  const relPath = str(p, 'relPath') || str(p, 'path');
  if (!host || !relPath) throw new Error('нужны host и relPath');
  const content = await sshMockRead({
    host,
    port: typeof p.port === 'number' ? p.port : 22,
    remoteRoot: str(p, 'remoteRoot') || undefined,
    relPath,
  });
  return { content };
}
