import { httpFetch } from '../platform/http';
import { tr } from '../i18n';
import { apiBase } from '../types';

/** One downloadable artifact from `GET /api/v1/lsp/manifest`. Binaries are uploaded by the owner to S3. */
export type LspManifestEntry = {
  /** Artifact id, also the path segment of `/api/v1/lsp/artifacts/{id}`. */
  id: string;
  /** Registry key: language id (`go`) or runtime (`runtime:node`). */
  key: string;
  version: string;
  platform: string;
  /** Absolute URL for the desktop download. */
  url: string;
  /** How to unpack the download: `tar.gz`, `zip`, or `file` (single binary). The URL has no extension. */
  format: LspArchiveFormat;
  sha256: string;
  size: number;
  /** Path inside the artifact (or the file itself for a single binary). */
  command: string;
  args: string[];
  runtime: string | null;
  /** Upstream project page. */
  sourceUrl: string;
  license: string;
};

export type LspArchiveFormat = 'tar.gz' | 'zip' | 'file';

type ManifestResponse = { entries?: unknown };

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asFormat(value: unknown): LspArchiveFormat {
  return value === 'tar.gz' || value === 'zip' ? value : 'file';
}

/** One manifest row from the backend JSON. Null when required fields are missing or malformed. */
export function parseManifestEntry(raw: unknown): LspManifestEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const id = asString(rec.id);
  const key = asString(rec.key);
  const url = asString(rec.url);
  const sha256 = asString(rec.sha256);
  const command = asString(rec.command);
  if (!id || !key || !url || !/^[0-9a-f]{64}$/.test(sha256) || !command) return null;
  const args = Array.isArray(rec.args) ? rec.args.filter((a): a is string => typeof a === 'string') : [];
  return {
    id,
    key,
    version: asString(rec.version),
    platform: asString(rec.platform),
    url: url.startsWith('http') ? url : `${apiBase()}${url}`,
    format: asFormat(rec.format),
    sha256,
    size: typeof rec.size === 'number' && Number.isFinite(rec.size) ? rec.size : 0,
    command,
    args,
    runtime: typeof rec.runtime === 'string' && rec.runtime ? rec.runtime : null,
    sourceUrl: asString(rec.sourceUrl),
    license: asString(rec.license),
  };
}

/** Artifacts for one platform (`darwin-arm64`, …). Desktop only; the request carries the session cookie. */
export async function fetchLspManifest(platform: string): Promise<LspManifestEntry[]> {
  // `include` sends the session cookie. On desktop the Rust bridge attaches it only for this value.
  const res = await httpFetch(
    `${apiBase()}/api/v1/lsp/manifest?platform=${encodeURIComponent(platform)}`,
    { headers: { Accept: 'application/json' }, credentials: 'include' },
  );
  if (!res.ok) throw new Error(tr('lib.lsp.manifestUnavailable', { status: res.status }));
  const body = (await res.json()) as ManifestResponse;
  const list = Array.isArray(body.entries) ? body.entries : [];
  return list.map(parseManifestEntry).filter((e): e is LspManifestEntry => e != null);
}
