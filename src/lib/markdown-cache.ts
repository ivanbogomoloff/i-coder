const MAX_ENTRIES = 128;

const cache = new Map<string, string>();

function cacheKey(kind: string, text: string, extra: string): string {
  return `${kind}\0${extra}\0${text}`;
}

/** In-memory LRU of rendered markdown HTML. Same key returns the same string. */
export function cachedMarkdownHtml(
  kind: string,
  text: string,
  render: () => string,
  extra = '',
): string {
  const key = cacheKey(kind, text, extra);
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const html = render();
  cache.set(key, html);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return html;
}

/** Keep the previous HTML string when the next render produced the same markup. */
export function reuseRenderedHtml(prev: string, next: string): string {
  return prev === next ? prev : next;
}

export function clearMarkdownHtmlCache(): void {
  cache.clear();
}

export function markdownHtmlCacheSize(): number {
  return cache.size;
}

export const MARKDOWN_HTML_CACHE_LIMIT = MAX_ENTRIES;

/** Quiet period before the `.md` preview re-parses while the source is edited. */
export const MARKDOWN_PREVIEW_DEBOUNCE_MS = 160;
