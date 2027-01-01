import { get } from 'svelte/store';
import { tr } from '../i18n';
import { getWorkspace } from '../fs/store';
import { openFiles, saveEditorFile } from '../fs/editor';
import { mappedSshConnections, sshConnections } from './connections';
import { mapLocalToRemoteRel, normalizeRelPath } from './paths';
import { remoteFsFor } from './remote-fs';
import { refreshRemoteTreeDir, sshActiveConnectionId } from './tree';
import type { SshConnection } from './types';

async function localBytes(path: string): Promise<Uint8Array> {
  const fs = getWorkspace();
  if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
  if (fs.readBytes) return fs.readBytes(path);
  const text = await fs.readFile(path);
  return new TextEncoder().encode(text);
}

async function uploadFile(conn: SshConnection, localPath: string): Promise<void> {
  const remoteRel = mapLocalToRemoteRel(localPath, conn.localRoot);
  if (remoteRel == null || remoteRel === '') {
    throw new Error(tr('modules.ssh.outsideMapping', { path: localPath }));
  }
  const open = get(openFiles).find((file) => file.path === localPath);
  if (open?.dirty) {
    const saved = await saveEditorFile(localPath);
    if (!saved) throw new Error(tr('modules.ssh.saveLocalFirst'));
  }
  const fs = remoteFsFor(conn.id);
  await fs.writeBytes(remoteRel, await localBytes(localPath));
}

async function uploadDirectory(conn: SshConnection, localPath: string): Promise<void> {
  const local = getWorkspace();
  if (!local) throw new Error(tr('lib.fs.projectNotOpen'));
  const remoteRel = mapLocalToRemoteRel(localPath, conn.localRoot);
  if (remoteRel == null) throw new Error(tr('modules.ssh.outsideMapping', { path: localPath }));
  const remote = remoteFsFor(conn.id);
  if (remoteRel) await remote.createDirectory(remoteRel).catch(() => undefined);
  const children = await local.listChildNames(localPath);
  for (const child of children) {
    const next = localPath ? `${localPath}/${child.name}` : child.name;
    if (child.kind === 'directory') await uploadDirectory(conn, next);
    else await uploadFile(conn, next);
  }
}

export function connectionsForLocalPath(localPath: string): SshConnection[] {
  const path = normalizeRelPath(localPath);
  return mappedSshConnections().filter((conn) => mapLocalToRemoteRel(path, conn.localRoot) != null);
}

export async function uploadLocalPath(connectionId: string, localPath: string): Promise<void> {
  const conn = get(sshConnections).find((item) => item.id === connectionId);
  if (!conn?.mappingEnabled) throw new Error(tr('modules.ssh.mappingMissing'));
  const fs = getWorkspace();
  if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
  const kind = await fs.entryKind(localPath);
  if (kind === 'directory') await uploadDirectory(conn, localPath);
  else await uploadFile(conn, localPath);
  if (get(sshActiveConnectionId) === connectionId) {
    const remoteRel = mapLocalToRemoteRel(localPath, conn.localRoot) ?? '';
    const parent = remoteRel.includes('/') ? remoteRel.slice(0, remoteRel.lastIndexOf('/')) : '';
    await refreshRemoteTreeDir(parent);
  }
}
