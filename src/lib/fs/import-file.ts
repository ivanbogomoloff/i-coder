import { tr } from '../i18n';
import { isTextLikePath } from '../llm/context-filter';
import {
  getWorkspace,
  refreshAfterPersistedFile,
  refreshCloudDirtyFlag,
  refreshTree,
  revealTreePath,
  withFileBusy,
} from './store';

/** Last path segment, without control characters or characters illegal in a file name. */
export function sanitizeFileName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().replace(/[. ]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(tr('editor.tree.enterName'));
  }
  return cleaned;
}

/** Write bytes into the open project and refresh the tree. Returns the project-relative path. */
export async function importFsBytes(parentDir: string, fileName: string, bytes: Uint8Array): Promise<string> {
  return withFileBusy(async () => {
    const fs = getWorkspace();
    if (!fs) throw new Error(tr('lib.fs.projectNotOpen'));
    if (!fs.writeBytes) throw new Error(tr('lib.fs.binaryWriteUnavailable'));
    const safe = sanitizeFileName(fileName);
    const path = await fs.uniqueChildPath(parentDir, safe);
    await fs.writeBytes(path, bytes);
    await refreshAfterPersistedFile(path);
    refreshCloudDirtyFlag();
    if (isTextLikePath(path)) {
      const text = new TextDecoder().decode(bytes);
      void import('../search/project-search').then((m) => m.upsertProjectSearchFile(path, text));
    }
    await refreshTree();
    await revealTreePath(path);
    return path;
  });
}

/** Copy picked local files into `parentDir`. */
export async function importLocalFiles(parentDir: string, files: Iterable<File>): Promise<string[]> {
  const paths: string[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    paths.push(await importFsBytes(parentDir, file.name, bytes));
  }
  return paths;
}
