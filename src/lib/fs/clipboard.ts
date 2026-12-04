import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import type { FsNode } from './workspace';
import {
  captureTreeNode,
  dropTreeEntry,
  getWorkspace,
  loadTreeBranch,
  refreshAfterPersistedFile,
  refreshCloudDirtyFlag,
  refreshTree,
  refreshTreeAfterMove,
  refreshTreeDir,
  revealTreePath,
  withFileBusy,
} from './store';
import { parentDirOf } from './tree-patch';
import { closePathsUnder, remapOpenPaths } from './editor';
import { resolveSaveAsPath } from './paste-tab';

export type FsClipboard = {
  mode: 'copy' | 'cut';
  path: string;
  kind: 'file' | 'directory';
};

export const fsClipboard = writable<FsClipboard | null>(null);

export function setClipboard(mode: 'copy' | 'cut', node: Pick<FsNode, 'path' | 'kind'>) {
  fsClipboard.set({ mode, path: node.path, kind: node.kind });
}

export function clearClipboard() {
  fsClipboard.set(null);
}

export async function pasteClipboard(targetDir: string): Promise<string | null> {
  return withFileBusy(async () => {
    const clip = get(fsClipboard);
    if (!clip) return null;

    const fs = getWorkspace();
    if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));

    const name = clip.path.split('/').pop()!;
    let dest = targetDir ? `${targetDir}/${name}` : name;

    if (dest === clip.path) {
      if (clip.mode === 'cut') clearClipboard();
      return clip.path;
    }
    if (dest.startsWith(`${clip.path}/`)) {
      throw new Error(tr('lib.fs.pasteIntoSource'));
    }

    if (await fs.exists(dest)) {
      dest = await fs.uniqueChildPath(targetDir, name);
    }

    if (clip.mode === 'copy') {
      await fs.copyEntry(clip.path, dest);
      await refreshTreeDir(targetDir);
      if (clip.kind === 'directory') await loadTreeBranch(dest);
    } else {
      const captured = captureTreeNode(clip.path);
      await fs.moveEntry(clip.path, dest);
      remapOpenPaths(clip.path, dest);
      clearClipboard();
      await refreshTreeAfterMove(clip.path, dest, captured);
    }

    refreshCloudDirtyFlag();
    void import('../search/project-search').then((m) => {
      if (clip.mode === 'cut') m.remapProjectSearchPath(clip.path, dest);
      else void m.reindexProjectSearch();
    });
    return dest;
  });
}

export async function deleteFsEntry(path: string): Promise<void> {
  return withFileBusy(async () => {
    const fs = getWorkspace();
    if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
    const parent = parentDirOf(path);
    dropTreeEntry(path);
    try {
      await fs.deleteEntry(path, { recursive: true });
      closePathsUnder(path);
      const clip = get(fsClipboard);
      if (clip && (clip.path === path || clip.path.startsWith(`${path}/`))) {
        clearClipboard();
      }
      await refreshAfterPersistedFile(path);
      await refreshTreeDir(parent);
    } catch (err) {
      await refreshTreeDir(parent);
      throw err;
    }
    refreshCloudDirtyFlag();
    void import('../search/project-search').then((m) => m.removeProjectSearchPath(path));
    void import('../embedding/service').then((m) => m.removeEmbeddingPath(path)).catch(() => undefined);
  });
}

export async function createFsFile(parentDir: string, name: string): Promise<string> {
  return withFileBusy(async () => {
    const fs = getWorkspace();
    if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
    const path = resolveSaveAsPath(parentDir, name);
    if (await fs.exists(path)) throw new Error(tr('lib.fs.alreadyExists'));
    await fs.createFile(path, '');
    await refreshAfterPersistedFile(path);
    refreshCloudDirtyFlag();
    void import('../search/project-search').then((m) => m.upsertProjectSearchFile(path, ''));
    await refreshTree();
    await revealTreePath(path);
    return path;
  });
}

export async function createFsDirectory(parentDir: string, name: string): Promise<string> {
  return withFileBusy(async () => {
    const fs = getWorkspace();
    if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
    const path = parentDir ? `${parentDir}/${name}` : name;
    if (await fs.exists(path)) throw new Error(tr('lib.fs.alreadyExists'));
    await fs.createDirectory(path);
    await refreshTreeDir(parentDir);
    refreshCloudDirtyFlag();
    return path;
  });
}

export async function renameFsEntry(from: string, newName: string): Promise<string> {
  return withFileBusy(async () => {
    const fs = getWorkspace();
    if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
    if (!newName.trim()) throw new Error(tr('lib.fs.nameEmpty'));
    if (newName.includes('/')) throw new Error(tr('lib.fs.nameNoSlash'));
    const parent = parentDirOf(from);
    const to = parent ? `${parent}/${newName}` : newName;
    if (to === from) return from;
    if (await fs.exists(to)) throw new Error(tr('lib.fs.alreadyExists'));
    const captured = captureTreeNode(from);
    await fs.moveEntry(from, to);
    remapOpenPaths(from, to);
    const clip = get(fsClipboard);
    if (clip && (clip.path === from || clip.path.startsWith(`${from}/`))) {
      fsClipboard.set({
        ...clip,
        path: clip.path === from ? to : `${to}${clip.path.slice(from.length)}`,
      });
    }
    await refreshAfterPersistedFile(from);
    await refreshAfterPersistedFile(to);
    await refreshTreeAfterMove(from, to, captured);
    refreshCloudDirtyFlag();
    void import('../search/project-search').then((m) => m.remapProjectSearchPath(from, to));
    return to;
  });
}

export function targetDirForNode(node: FsNode | null): string {
  if (!node) return '';
  if (node.kind === 'directory') return node.path;
  return parentDirOf(node.path);
}
