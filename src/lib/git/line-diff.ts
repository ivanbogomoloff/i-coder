export type LineChangeCounts = {
  added: number;
  deleted: number;
  binary: boolean;
};

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function multisetCounts(before: string[], after: string[]): { added: number; deleted: number } {
  const counts = new Map<string, number>();
  for (const line of before) counts.set(line, (counts.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of after) {
    const left = counts.get(line) ?? 0;
    if (left > 0) counts.set(line, left - 1);
    else added += 1;
  }
  let deleted = 0;
  for (const left of counts.values()) deleted += left;
  return { added, deleted };
}

function lcsCounts(before: string[], after: string[]): { added: number; deleted: number } {
  const width = after.length + 1;
  const dp = new Uint32Array((before.length + 1) * width);
  for (let i = 1; i <= before.length; i += 1) {
    for (let j = 1; j <= after.length; j += 1) {
      dp[i * width + j] =
        before[i - 1] === after[j - 1]
          ? dp[(i - 1) * width + (j - 1)] + 1
          : Math.max(dp[(i - 1) * width + j], dp[i * width + (j - 1)]);
    }
  }
  const common = dp[before.length * width + after.length];
  return { deleted: before.length - common, added: after.length - common };
}

/** Line add/delete counts. A NUL byte marks the file binary. */
export function lineChangeCounts(before: string, after: string): LineChangeCounts {
  if (before.includes('\0') || after.includes('\0')) {
    return { added: 0, deleted: 0, binary: true };
  }
  const a = splitLines(before);
  const b = splitLines(after);
  const counts = a.length * b.length > 1_500_000 ? multisetCounts(a, b) : lcsCounts(a, b);
  return { ...counts, binary: false };
}

/**
 * 1-based line in `after` where the first difference starts.
 * A deletion at the end lands on the last remaining line. Identical or binary text returns null.
 */
export function firstChangedLine(before: string, after: string): number | null {
  if (before.includes('\0') || after.includes('\0')) return null;
  const left = splitLines(before);
  const right = splitLines(after);
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i += 1) {
    if (left[i] !== right[i]) return i + 1;
  }
  if (right.length > left.length) return left.length + 1;
  if (right.length < left.length) return Math.max(1, right.length);
  return null;
}

/** Right-hand side of a GitLab-style compare: preferred remote base, else main, else master. */
export function defaultCompareTarget(names: string[], source: string, preferred?: string | null): string {
  if (preferred && names.includes(preferred) && preferred !== source) return preferred;
  if (names.includes('main') && source !== 'main') return 'main';
  if (names.includes('master') && source !== 'master') return 'master';
  return names.find((name) => name !== source) ?? source;
}
