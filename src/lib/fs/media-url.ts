import { tr } from '../i18n';
import { IdbWorkspaceFs } from '../cloud/idbFs';
import { getPasteMedia, isPasteTab } from './paste-tab';
import { blobForPreview, joinAbsPath, mimeForPath } from './preview';
import type { AnyWorkspaceFs } from './store';
import { WorkspaceFs } from './workspace';

export type MediaPlaybackUrl = {
  url: string;
  /** Blob URLs must be revoked. Asset-protocol URLs must not. */
  revoke: boolean;
};

function blobUrl(blob: Blob): MediaPlaybackUrl {
  return { url: URL.createObjectURL(blob), revoke: true };
}

function blobFromBytes(bytes: Uint8Array, mime: string): Blob {
  return new Blob([bytes as BlobPart], { type: mime });
}

async function blobFromLocalFile(
  file: File | Blob | { arrayBuffer(): Promise<ArrayBuffer>; type?: string },
  path: string,
): Promise<Blob> {
  if (file instanceof Blob) return blobForPreview(file, path);
  const type = file.type && file.type !== 'application/octet-stream' ? file.type : mimeForPath(path);
  return new Blob([await file.arrayBuffer()], { type });
}

/** Streamable URL for video, audio, and PDF. Does not copy a local disk file into JS memory. */
export async function mediaPlaybackUrl(fs: AnyWorkspaceFs | null, path: string): Promise<MediaPlaybackUrl> {
  if (isPasteTab(path)) {
    const media = getPasteMedia(path);
    if (!media) throw new Error(tr('editor.media.pasteMissing'));
    return blobUrl(blobFromBytes(media.bytes, media.mime || mimeForPath(path)));
  }
  if (!fs) throw new Error(tr('editor.preview.unsupportedFs'));

  if (fs instanceof WorkspaceFs) {
    const file = await (await fs.fileHandle(path)).getFile();
    return blobUrl(await blobFromLocalFile(file, path));
  }

  if (fs.backend === 'native' && fs.rootPath) {
    const abs = joinAbsPath(fs.rootPath, path);
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    return { url: convertFileSrc(abs), revoke: false };
  }

  if (fs instanceof IdbWorkspaceFs || fs.readBytes) {
    if (!fs.readBytes) throw new Error(tr('editor.preview.unsupportedFs'));
    const bytes = await fs.readBytes(path);
    return blobUrl(blobFromBytes(bytes, mimeForPath(path)));
  }

  throw new Error(tr('editor.preview.unsupportedFs'));
}

/** Bust the asset-protocol cache after the file on disk changes. Blob URLs stay as-is. */
export function mediaPlaybackSrc(playback: MediaPlaybackUrl, epoch: number): string {
  if (playback.revoke || epoch <= 0) return playback.url;
  return playback.url.includes('?') ? `${playback.url}&v=${epoch}` : `${playback.url}?v=${epoch}`;
}
