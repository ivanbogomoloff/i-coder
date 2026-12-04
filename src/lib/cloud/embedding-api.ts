import { httpFetch } from '../platform/http';
import { tr } from '../i18n';
import { apiBase } from '../types';
import { CloudApiError, getArchiveBytes } from './api';

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return httpFetch(`${apiBase()}${path}`, {
    credentials: 'include',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
}

export async function setCloudEmbeddingEnabled(projectId: string, enabled: boolean): Promise<void> {
  const res = await apiFetch(`/api/projects/${projectId}/embedding`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) throw new CloudApiError('embedding_flag', tr('lib.cloud.embeddingFlagFailed'), res.status);
}

export async function embeddingIndexUploadUrl(projectId: string): Promise<string> {
  const res = await apiFetch(`/api/projects/${projectId}/embedding-index/upload`, { method: 'POST' });
  if (!res.ok) throw new CloudApiError('embedding_upload', tr('lib.cloud.embeddingUploadPrepareFailed'), res.status);
  const json = (await res.json()) as { url?: string };
  if (!json.url) throw new CloudApiError('embedding_upload', tr('lib.cloud.embeddingEmptyUrl'), res.status);
  return json.url;
}

export async function embeddingIndexDownloadUrl(projectId: string): Promise<string> {
  const res = await apiFetch(`/api/projects/${projectId}/embedding-index/download`);
  if (!res.ok) throw new CloudApiError('embedding_download', tr('lib.cloud.embeddingNotFound'), res.status);
  const json = (await res.json()) as { url?: string };
  if (!json.url) throw new CloudApiError('embedding_download', tr('lib.cloud.embeddingEmptyUrl'), res.status);
  return json.url;
}

export async function putIndexBlob(url: string, data: Uint8Array): Promise<void> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const res = await httpFetch(url, {
    method: 'PUT',
    body: new Blob([copy], { type: 'application/octet-stream' }),
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  if (!res.ok) throw new CloudApiError('embedding_upload', tr('lib.cloud.embeddingUploadFailed'), res.status);
}

export { getArchiveBytes };
