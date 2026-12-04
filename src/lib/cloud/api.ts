import { httpFetch } from '../platform/http';
import { tr } from '../i18n';
import { apiBase } from '../types';

export type CloudProject = {
  id: string;
  user_id: string;
  name: string;
  size_bytes: number;
  created_at: string;
  updated_at: string;
  updated_by?: string;
  updated_by_email?: string;
  is_owner?: boolean;
  local_paths?: string[];
  embedding_enabled?: boolean;
};

export type ProjectMember = {
  user_id: string;
  display_name: string;
  is_owner: boolean;
  joined_at: string;
};

export type ProjectShareLink = {
  url: string;
  expires_at: string;
  ttl_seconds: number;
};

export class CloudApiError extends Error {
  code: string;
  status: number;
  traceId: string;

  constructor(code: string, message: string, status: number, traceId = '') {
    super(message);
    this.name = 'CloudApiError';
    this.code = code;
    this.status = status;
    this.traceId = traceId;
  }
}

async function readError(res: Response): Promise<CloudApiError> {
  let code = 'error';
  let message = `request failed (${res.status})`;
  let traceId = '';
  try {
    const json = (await res.json()) as { error?: { code?: string; message?: string; trace_id?: string } };
    if (json.error?.code) code = json.error.code;
    if (json.error?.message) message = json.error.message;
    if (typeof json.error?.trace_id === 'string') traceId = json.error.trace_id;
  } catch {
    /* ignore */
  }
  return new CloudApiError(code, message, res.status, traceId);
}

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

export async function listCloudProjects(): Promise<CloudProject[]> {
  const res = await apiFetch('/api/projects');
  if (!res.ok) throw await readError(res);
  const json = (await res.json()) as { projects?: CloudProject[] };
  return json.projects ?? [];
}

export async function importPrepare(
  name: string,
  sizeBytes: number,
): Promise<{ staging_id: string; url: string; max_bytes: number; name: string }> {
  const res = await apiFetch('/api/projects/import/prepare', {
    method: 'POST',
    body: JSON.stringify({ name, size_bytes: sizeBytes }),
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as { staging_id: string; url: string; max_bytes: number; name: string };
}

export async function importFinalize(
  name: string,
  stagingId: string,
  sizeBytes: number,
): Promise<CloudProject> {
  const res = await apiFetch('/api/projects/import/finalize', {
    method: 'POST',
    body: JSON.stringify({ name, staging_id: stagingId, size_bytes: sizeBytes }),
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as CloudProject;
}

export async function deleteCloudProject(id: string): Promise<void> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 204) throw await readError(res);
}

export async function addLocalPath(projectId: string, path: string): Promise<string[]> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/local-paths`, {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
  if (!res.ok) throw await readError(res);
  const json = (await res.json()) as { local_paths?: string[] };
  return json.local_paths ?? [];
}

export async function listLocalPaths(projectId: string): Promise<string[]> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/local-paths`);
  if (!res.ok) throw await readError(res);
  const json = (await res.json()) as { local_paths?: string[] };
  return json.local_paths ?? [];
}

export async function archiveUploadUrl(
  projectId: string,
): Promise<{ url: string; max_bytes: number }> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/archive/upload`, {
    method: 'POST',
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as { url: string; max_bytes: number };
}

export async function archiveCommit(
  projectId: string,
  sizeBytes: number,
  baseUpdatedAt: string,
): Promise<{ updated_at: string; updated_by?: string }> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/archive/commit`, {
    method: 'POST',
    body: JSON.stringify({ size_bytes: sizeBytes, base_updated_at: baseUpdatedAt }),
  });
  if (!res.ok) throw await readError(res);
  const json = (await res.json()) as { updated_at?: string; updated_by?: string };
  return { updated_at: json.updated_at ?? '', updated_by: json.updated_by };
}

export async function createProjectShare(projectId: string): Promise<ProjectShareLink> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/share`, { method: 'POST' });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as ProjectShareLink;
}

export async function redeemProjectShare(token: string): Promise<CloudProject> {
  const res = await apiFetch(`/api/project/share/${encodeURIComponent(token)}`);
  if (!res.ok) throw await readError(res);
  const json = (await res.json()) as { project?: CloudProject };
  if (!json.project?.id) throw new CloudApiError('not_found', tr('lib.cloud.projectNotFound'), 404);
  return json.project;
}

export async function listProjectMembers(projectId: string): Promise<ProjectMember[]> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/members`);
  if (!res.ok) throw await readError(res);
  const json = (await res.json()) as { members?: ProjectMember[] };
  return json.members ?? [];
}

export async function removeProjectMember(projectId: string, userId: string): Promise<void> {
  const res = await apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
  if (!res.ok && res.status !== 204) throw await readError(res);
}

export async function archiveDownloadUrl(projectId: string): Promise<string> {
  const res = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/archive/download`);
  if (!res.ok) throw await readError(res);
  const json = (await res.json()) as { url?: string };
  if (!json.url) throw new CloudApiError('not_found', tr('lib.cloud.archiveNotFound'), 404);
  return json.url;
}

export async function putArchive(url: string, data: Uint8Array): Promise<void> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const res = await httpFetch(url, {
    method: 'PUT',
    body: new Blob([copy], { type: 'application/gzip' }),
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Length': String(data.byteLength),
    },
  });
  if (!res.ok) {
    throw new CloudApiError('upload_failed', tr('lib.cloud.uploadFailed'), res.status);
  }
}

export async function getArchiveBytes(url: string): Promise<Uint8Array> {
  const res = await httpFetch(url);
  if (!res.ok) {
    throw new CloudApiError('download_failed', tr('lib.cloud.downloadFailed'), res.status);
  }
  return new Uint8Array(await res.arrayBuffer());
}
