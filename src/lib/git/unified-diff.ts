type Edit = { type: 'eq' | 'del' | 'ins'; line: string };

const CONTEXT = 3;
/** Above this, a full LCS is too expensive; fall back to a single middle hunk. */
const LCS_CELL_LIMIT = 1_500_000;

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lcsEdits(before: string[], after: string[]): Edit[] {
  const n = before.length;
  const m = after.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      dp[i * width + j] =
        before[i - 1] === after[j - 1]
          ? dp[(i - 1) * width + (j - 1)] + 1
          : Math.max(dp[(i - 1) * width + j], dp[i * width + (j - 1)]);
    }
  }
  const edits: Edit[] = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && before[i - 1] === after[j - 1]) {
      edits.push({ type: 'eq', line: before[i - 1] });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dp[i * width + (j - 1)] >= dp[(i - 1) * width + j])) {
      edits.push({ type: 'ins', line: after[j - 1] });
      j -= 1;
    } else {
      edits.push({ type: 'del', line: before[i - 1] });
      i -= 1;
    }
  }
  edits.reverse();
  return edits;
}

function edgeEdits(before: string[], after: string[]): Edit[] {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const edits: Edit[] = [];
  for (let i = 0; i < prefix; i += 1) edits.push({ type: 'eq', line: before[i] });
  for (let i = prefix; i < before.length - suffix; i += 1) edits.push({ type: 'del', line: before[i] });
  for (let i = prefix; i < after.length - suffix; i += 1) edits.push({ type: 'ins', line: after[i] });
  for (let i = 0; i < suffix; i += 1) edits.push({ type: 'eq', line: before[before.length - suffix + i] });
  return edits;
}

function formatHunk(edits: Edit[], start: number, end: number): string {
  let oldStart = 1;
  let newStart = 1;
  for (let i = 0; i < start; i += 1) {
    if (edits[i].type !== 'ins') oldStart += 1;
    if (edits[i].type !== 'del') newStart += 1;
  }
  let oldCount = 0;
  let newCount = 0;
  const body: string[] = [];
  for (let i = start; i < end; i += 1) {
    const edit = edits[i];
    if (edit.type !== 'ins') oldCount += 1;
    if (edit.type !== 'del') newCount += 1;
    const mark = edit.type === 'ins' ? '+' : edit.type === 'del' ? '-' : ' ';
    body.push(`${mark}${edit.line}`);
  }
  const oldLine = oldCount === 0 ? 0 : oldStart;
  const newLine = newCount === 0 ? 0 : newStart;
  return [`@@ -${oldLine},${oldCount} +${newLine},${newCount} @@`, ...body].join('\n');
}

function hunks(edits: Edit[]): string[] {
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < edits.length; i += 1) {
    if (edits[i].type === 'eq') continue;
    const start = Math.max(0, i - CONTEXT);
    const end = Math.min(edits.length, i + CONTEXT + 1);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end) last.end = end;
    else ranges.push({ start, end });
  }
  return ranges.map((range) => formatHunk(edits, range.start, range.end));
}

/** Unified diff of two texts. A NUL byte is reported as binary, without a body. */
export function unifiedDiff(path: string, before: string, after: string): string {
  if (before.includes('\0') || after.includes('\0')) {
    return `Бинарный файл ${path}. Содержимое diff не передано.`;
  }
  const a = splitLines(before);
  const b = splitLines(after);
  const oldName = a.length ? `a/${path}` : '/dev/null';
  const newName = b.length ? `b/${path}` : '/dev/null';
  const header = `diff --git a/${path} b/${path}\n--- ${oldName}\n+++ ${newName}`;
  if (before === after) return `${header}\n(без изменений)`;
  const edits = a.length * b.length > LCS_CELL_LIMIT ? edgeEdits(a, b) : lcsEdits(a, b);
  const body = hunks(edits);
  return body.length ? `${header}\n${body.join('\n')}` : `${header}\n(без изменений)`;
}
