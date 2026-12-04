import type { ProjectFs } from '../fs/workspace';
import { tr } from '../i18n';
import {
  archiveCommit,
  archiveDownloadUrl,
  archiveUploadUrl,
  getArchiveBytes,
  importFinalize,
  importPrepare,
  putArchive,
} from './api';
import { packFromIdbFs, packFromWorkspaceFs, unpackTarGz } from './archive';
import type { IdbWorkspaceFs } from './idbFs';
import type { SyncProgress } from './types';

export type { SyncProgress };

export async function uploadArchiveToCloud(opts: {
  archive: Uint8Array;
  projectId: string | null;
  projectName: string;
  baseUpdatedAt?: string | null;
  onProgress?: (p: SyncProgress) => void;
}): Promise<{ projectId: string; projectName: string; updatedAt: string }> {
  const report = (p: SyncProgress) => opts.onProgress?.(p);
  const size = opts.archive.byteLength;

  // Existing cloud project: replace archive in place.
  if (opts.projectId) {
    report({
      phase: 'upload',
      doneBytes: 0,
      totalBytes: size,
      message: tr('lib.cloud.uploading'),
    });
    const { url } = await archiveUploadUrl(opts.projectId);
    await putArchive(url, opts.archive);
    report({
      phase: 'commit',
      doneBytes: size,
      totalBytes: size,
      message: tr('lib.cloud.committing'),
    });
    const committed = await archiveCommit(opts.projectId, size, opts.baseUpdatedAt ?? '');
    report({
      phase: 'done',
      doneBytes: size,
      totalBytes: size,
      message: tr('lib.cloud.synced'),
    });
    return {
      projectId: opts.projectId,
      projectName: opts.projectName,
      updatedAt: committed.updated_at,
    };
  }

  // New import: staging upload first, then create DB row.
  report({ phase: 'pack', doneBytes: 0, totalBytes: 0, message: tr('lib.cloud.preparing') });
  const prepared = await importPrepare(opts.projectName || 'project', size);
  report({
    phase: 'upload',
    doneBytes: 0,
    totalBytes: size,
    message: tr('lib.cloud.uploading'),
  });
  await putArchive(prepared.url, opts.archive);
  report({
    phase: 'commit',
    doneBytes: size,
    totalBytes: size,
    message: tr('lib.cloud.creatingProject'),
  });
  const project = await importFinalize(prepared.name, prepared.staging_id, size);
  report({
    phase: 'done',
    doneBytes: size,
    totalBytes: size,
    message: tr('lib.cloud.synced'),
  });
  return { projectId: project.id, projectName: project.name, updatedAt: project.updated_at };
}

export async function syncLocalFolderToCloud(opts: {
  fs: ProjectFs;
  projectName: string;
  onProgress?: (p: SyncProgress) => void;
}): Promise<{ projectId: string; projectName: string; archive: Uint8Array }> {
  opts.onProgress?.({ phase: 'pack', doneBytes: 0, totalBytes: 0, message: tr('lib.fs.packing') });
  const archive = await packFromWorkspaceFs(opts.fs);
  const result = await uploadArchiveToCloud({
    archive,
    projectId: null,
    projectName: opts.projectName,
    onProgress: opts.onProgress,
  });
  return { ...result, archive };
}

export async function syncIdbProjectToCloud(opts: {
  fs: IdbWorkspaceFs;
  baseUpdatedAt?: string | null;
  onProgress?: (p: SyncProgress) => void;
}): Promise<{ updatedAt: string }> {
  opts.onProgress?.({ phase: 'pack', doneBytes: 0, totalBytes: 0, message: tr('lib.fs.packing') });
  const archive = await packFromIdbFs(opts.fs);
  const result = await uploadArchiveToCloud({
    archive,
    projectId: opts.fs.projectId,
    projectName: opts.fs.name,
    baseUpdatedAt: opts.baseUpdatedAt,
    onProgress: opts.onProgress,
  });
  await opts.fs.markSynced();
  return { updatedAt: result.updatedAt };
}

export async function downloadCloudArchive(
  projectId: string,
  onProgress?: (p: SyncProgress) => void,
): Promise<Uint8Array> {
  onProgress?.({ phase: 'download', doneBytes: 0, totalBytes: 0, message: tr('lib.cloud.downloading') });
  const url = await archiveDownloadUrl(projectId);
  const bytes = await getArchiveBytes(url);
  onProgress?.({
    phase: 'extract',
    doneBytes: bytes.byteLength,
    totalBytes: bytes.byteLength,
    message: tr('lib.cloud.extracting'),
  });
  return bytes;
}

export function entriesFromArchive(archive: Uint8Array) {
  return unpackTarGz(archive);
}
