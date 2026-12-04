import type { WebSearchHit } from './types';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asHit(item: unknown): WebSearchHit | null {
  if (!item || typeof item !== 'object') return null;
  const row = item as Record<string, unknown>;
  const title = text(row.title);
  const url = text(row.url) || text(row.link);
  const snippet = text(row.snippet) || text(row.description);
  if (!title || !url) return null;
  if (!/^https?:\/\//i.test(url)) return null;
  return { title, url, snippet };
}

function listFrom(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const row = raw as Record<string, unknown>;
  if (Array.isArray(row.results)) return row.results;
  if (Array.isArray(row.items)) return row.items;
  return [];
}

/** Accepts a bare array or `{ results | items: [...] }` with title/url/snippet (or link/description). */
export function normalizeWebSearchHits(raw: unknown, limit = 8): WebSearchHit[] {
  const hits: WebSearchHit[] = [];
  for (const item of listFrom(raw)) {
    const hit = asHit(item);
    if (!hit) continue;
    hits.push(hit);
    if (hits.length >= limit) break;
  }
  return hits;
}
