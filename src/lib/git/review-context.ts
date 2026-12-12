import type { ReviewThreadAnchor } from '../stores/chat-sessions';

/** Stable for every review thread. Line number and diff text stay in the user message. */
export const REVIEW_THREAD_SYSTEM_NOTE = `This conversation is a git review thread attached to a diff line or a selected range of lines.
A <review_anchor> block on the user message is hidden IDE context: file, side (old or new), the 1-based line or line range, the text when the thread was opened, and a short excerpt. The user did not type it. Do not quote the anchor unless asked.
Answer the comment in this thread. In agent modes you may change project files to address the comment. Prefer the anchored file and the surrounding change unless the user asks for more.
Do not open editor tabs. open_file does nothing in this thread.`;

const EXCERPT_RADIUS = 20;
const EXCERPT_MAX_CHARS = 4000;

export function excerptAroundLine(
  text: string,
  line: number,
  radius = EXCERPT_RADIUS,
  endLine = line,
): { found: boolean; lineText: string; excerpt: string } {
  const lines = text.split('\n');
  if (line < 1 || line > lines.length) return { found: false, lineText: '', excerpt: '' };
  const last = Math.min(lines.length, Math.max(line, endLine));
  const start = Math.max(1, line - radius);
  const end = Math.min(lines.length, last + radius);
  const body = lines
    .slice(start - 1, end)
    .map((row, index) => {
      const n = start + index;
      const mark = n >= line && n <= last ? '>' : ' ';
      return `${mark} ${n} | ${row}`;
    })
    .join('\n');
  const excerpt = body.length > EXCERPT_MAX_CHARS ? `${body.slice(0, EXCERPT_MAX_CHARS)}\n…` : body;
  return { found: true, lineText: lines[line - 1] ?? '', excerpt };
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** Hidden block for the model. The typed comment is not included. */
export function formatReviewAnchor(input: {
  path: string;
  side: 'old' | 'new';
  line: number;
  endLine?: number;
  lineText: string;
  excerpt: string | null;
  missing: boolean;
}): string {
  const end = input.endLine && input.endLine > input.line ? input.endLine : 0;
  const open = end
    ? `<review_anchor file="${escapeAttr(input.path)}" side="${input.side}" line="${input.line}" end="${end}">`
    : `<review_anchor file="${escapeAttr(input.path)}" side="${input.side}" line="${input.line}">`;
  const lines = [
    open,
    end
      ? `Lines ${input.line}-${end} when the thread was opened: ${input.lineText}`
      : `Line when the thread was opened: ${input.lineText}`,
  ];
  if (input.missing || !input.excerpt) {
    lines.push('Current comparison: this line is not in the diff anymore.');
  } else {
    lines.push(
      end
        ? 'Current comparison excerpt (marked lines are prefixed with >):'
        : 'Current comparison excerpt (the marked line is prefixed with >):',
    );
    lines.push(input.excerpt);
  }
  lines.push('</review_anchor>');
  return lines.join('\n');
}

/** Model sees the anchor. The chat bubble keeps the typed text. */
export function reviewUserMessage(
  typed: string,
  anchorBlock: string,
): { content: string; displayContent: string } {
  const content = anchorBlock ? `${anchorBlock}\n\n${typed}` : typed;
  return { content, displayContent: typed };
}

/** Reads the current compare snapshot. Missing line keeps the saved line text. */
export async function buildReviewAnchorBlock(anchor: ReviewThreadAnchor): Promise<string> {
  try {
    const { get } = await import('svelte/store');
    const { compareSnapshot } = await import('./compare');
    const { blobText } = await import('./repo');
    const snap = get(compareSnapshot);
    const present = !!snap && !snap.loading && !snap.error && snap.files.some((file) => file.path === anchor.path);
    if (!present || !snap) {
      return formatReviewAnchor({ ...anchor, excerpt: null, missing: true });
    }
    const [before, after] = await Promise.all([
      snap.baseOid ? blobText(snap.baseOid, anchor.path) : Promise.resolve(''),
      snap.headOid ? blobText(snap.headOid, anchor.path) : Promise.resolve(''),
    ]);
    const doc = anchor.side === 'old' ? before : after;
    const around = excerptAroundLine(doc, anchor.line, EXCERPT_RADIUS, anchor.endLine ?? anchor.line);
    if (!around.found) return formatReviewAnchor({ ...anchor, excerpt: null, missing: true });
    return formatReviewAnchor({ ...anchor, excerpt: around.excerpt, missing: false });
  } catch {
    return formatReviewAnchor({ ...anchor, excerpt: null, missing: true });
  }
}
