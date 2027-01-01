import { tr } from '../i18n';
import { connectionsForLocalPath, uploadLocalPath } from './upload';
import { sshConnections } from './connections';
import { get } from 'svelte/store';

export type ConnectionUploadLeaf = {
  id: string;
  label: string;
  onclick: () => void;
};

export function connectionUploadLeaves(
  localPath: string | null | undefined,
  onDone: (message: string) => void,
  onError: (err: unknown) => void,
): ConnectionUploadLeaf[] {
  if (!localPath) return [];
  return connectionsForLocalPath(localPath).map((conn) => ({
    id: `ssh-upload-${conn.id}`,
    label: tr('editor.connections.upload', { name: conn.name }),
    onclick: () => {
      void uploadLocalPath(conn.id, localPath)
        .then(() => onDone(tr('modules.ssh.uploaded', { name: conn.name })))
        .catch(onError);
    },
  }));
}

export function connectionNameOf(id: string): string {
  return get(sshConnections).find((conn) => conn.id === id)?.name ?? id;
}
