import { badgeLabel } from '../stores/composer';

/** `path/file.ext Lstart:end` outside fenced code, including inside inline code. */
const CITE_RE =
  /((?:[\w.+@-]+\/)*[\w.+@-]+\.[A-Za-z][A-Za-z0-9]*) L(\d+):(\d+)/g;

const PATH_LIKE_RE = /^(?:[\w.+@-]+\/)*[\w.+@-]+\.[A-Za-z][A-Za-z0-9]*$/;

const FENCED_BLOCK_RE = /(<details class="chat-code"[\s\S]*?<\/details>)/g;

const SKIP_CODE_ANCESTOR = 'pre, details.chat-code, .md-code, .md-mermaid';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Strip a leading `./` from a relative project path. */
export function normalizeProjectFilePath(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
}

/** True when the whole string looks like a project-relative file path. */
export function looksLikeProjectFilePath(raw: string): boolean {
  const path = normalizeProjectFilePath(raw);
  if (!path || path.length > 512) return false;
  if (/[\s()\\$]/.test(path) || path.includes('->') || path.includes('::')) return false;
  return PATH_LIKE_RE.test(path);
}

function citeButton(path: string, start?: number, end?: number): string {
  if (start != null && end != null) {
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    const label = badgeLabel({ path, startLine: lo, endLine: hi });
    const title = `${path}:${lo}-${hi}`;
    return (
      `<button type="button" class="file-cite"` +
      ` data-path="${escapeHtml(path)}"` +
      ` data-start="${lo}"` +
      ` data-end="${hi}"` +
      ` title="${escapeHtml(title)}">${escapeHtml(label)}</button>`
    );
  }
  const label = badgeLabel({ path });
  return (
    `<button type="button" class="file-cite"` +
    ` data-path="${escapeHtml(path)}"` +
    ` title="${escapeHtml(path)}">${escapeHtml(label)}</button>`
  );
}

function pathCiteButtonEl(path: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'file-cite';
  btn.dataset.path = path;
  btn.title = path;
  btn.textContent = badgeLabel({ path });
  return btn;
}

function replaceCites(text: string): string {
  return text.replace(
    new RegExp(CITE_RE.source, 'g'),
    (match, path: string, start: string, end: string, offset: number) => {
      const prev = offset > 0 ? text[offset - 1] : '';
      if (prev && /[\w.+@/-]/.test(prev)) return match;
      const startN = Number(start);
      const endN = Number(end);
      if (startN < 1 || endN < 1) return match;
      return citeButton(path, startN, endN);
    },
  );
}

/** Turn file citations in rendered assistant HTML into clickable chips. */
export function linkifyFileCitationsHtml(html: string): string {
  return html
    .split(FENCED_BLOCK_RE)
    .map((part) => {
      if (part.startsWith('<details class="chat-code"')) return part;
      return part.replace(/>([^<]*)</g, (full, text: string) => {
        if (!text.includes(' L')) return full;
        const next = replaceCites(text);
        return next === text ? full : `>${next}<`;
      });
    })
    .join('');
}

function shouldSkipCodeEl(el: HTMLElement): boolean {
  if (el.closest(SKIP_CODE_ANCESTOR)) return true;
  if (el.querySelector('.file-cite')) return true;
  if (el.classList.contains('file-cite')) return true;
  return false;
}

/**
 * Turn path-like inline `<code>` into `.file-cite` when the file exists.
 * Returns a disposer that cancels in-flight work (DOM is left as-is).
 */
export function enhanceExistingFilePaths(
  root: HTMLElement,
  exists: (path: string) => Promise<boolean>,
): () => void {
  let cancelled = false;

  const job = async () => {
    const codes = [...root.querySelectorAll<HTMLElement>('code')];
    for (const el of codes) {
      if (cancelled || !root.isConnected || !el.isConnected) return;
      if (shouldSkipCodeEl(el)) continue;
      const raw = el.textContent ?? '';
      if (!looksLikeProjectFilePath(raw)) continue;
      const path = normalizeProjectFilePath(raw);
      let ok = false;
      try {
        ok = await exists(path);
      } catch {
        ok = false;
      }
      if (cancelled || !el.isConnected || !root.contains(el)) return;
      if (!ok) continue;
      el.replaceWith(pathCiteButtonEl(path));
    }
  };

  void job();
  return () => {
    cancelled = true;
  };
}
