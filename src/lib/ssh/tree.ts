import { get, writable } from 'svelte/store';
import type { FsNode } from '../fs/workspace';
import { walkVisibleTree } from '../fs/visible-tree';
import { emptyGitIgnoreMatcher } from '../llm/gitignore';
import { sshConnections } from './connections';
import { remoteFsFor, resetRemoteFsAdapters } from './remote-fs';
import { sshClose } from './api';
import { isDesktop } from '../platform/detect';

export const sshSidebarOpen = writable(false);
export const sshActiveConnectionId = writable<string | null>(null);
export const remoteTreeStore = writable<FsNode[]>([]);
export const remoteTreeExpanded = writable<Record<string, boolean>>({});
export const remoteTreeBusy = writable(false);
export const remoteTreeError = writable('');

const TREE_WALK_DEPTH = 1;

export async function openRemoteTree(connectionId: string): Promise<void> {
  sshActiveConnectionId.set(connectionId);
  remoteTreeError.set('');
  remoteTreeBusy.set(true);
  remoteTreeExpanded.set({});
  try {
    const fs = remoteFsFor(connectionId);
    const tree = await walkVisibleTree(fs, emptyGitIgnoreMatcher(), TREE_WALK_DEPTH);
    remoteTreeStore.set(tree);
  } catch (err) {
    remoteTreeStore.set([]);
    remoteTreeError.set(err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    remoteTreeBusy.set(false);
  }
}

export async function refreshRemoteTree(): Promise<void> {
  const id = get(sshActiveConnectionId);
  if (!id) {
    remoteTreeStore.set([]);
    return;
  }
  await openRemoteTree(id);
}

export async function ensureRemoteTreeBranch(path: string): Promise<void> {
  const id = get(sshActiveConnectionId);
  if (!id) return;
  const fs = remoteFsFor(id);
  const children = await walkVisibleTree(fs, emptyGitIgnoreMatcher(), TREE_WALK_DEPTH, path, 0);
  remoteTreeStore.update((nodes) => replaceChildren(nodes, path, children));
}

export async function refreshRemoteTreeDir(parentPath: string): Promise<void> {
  if (!parentPath) {
    await refreshRemoteTree();
    return;
  }
  await ensureRemoteTreeBranch(parentPath);
}

function replaceChildren(nodes: FsNode[], path: string, children: FsNode[]): FsNode[] {
  return nodes.map((node) => {
    if (node.path === path) return { ...node, children };
    if (node.children && path.startsWith(`${node.path}/`)) {
      return { ...node, children: replaceChildren(node.children, path, children) };
    }
    return node;
  });
}

export function findRemoteTreeNode(path: string, nodes: FsNode[] = get(remoteTreeStore)): FsNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.children) {
      const found = findRemoteTreeNode(path, node.children);
      if (found) return found;
    }
  }
  return null;
}

export function resetRemoteTree(): void {
  const ids = get(sshConnections).map((conn) => conn.id);
  sshSidebarOpen.set(false);
  sshActiveConnectionId.set(null);
  remoteTreeStore.set([]);
  remoteTreeExpanded.set({});
  remoteTreeBusy.set(false);
  remoteTreeError.set('');
  resetRemoteFsAdapters();
  if (!isDesktop()) return;
  for (const id of ids) void sshClose(id).catch(() => undefined);
}
