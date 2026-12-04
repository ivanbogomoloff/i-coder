import { validateConflictEdit } from './conflict-markers';

/**
 * Protocol separator is the last line that is exactly `=======` before `>>>>>>> REPLACE`.
 * A git conflict's own `=======` stays inside SEARCH.
 * Used only for conflict-resolve sessions, not for the agent edit_file parser.
 */
function splitOnLastEqualsLine(inner: string): { search: string; replace: string } | null {
  const lines = inner.replace(/\r\n/g, '\n').split('\n');
  let sep = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] === '=======') sep = i;
  }
  if (sep < 0) return null;
  return {
    search: lines.slice(0, sep).join('\n'),
    replace: lines.slice(sep + 1).join('\n'),
  };
}

function stripEdges(text: string): string {
  return text.replace(/\r?\n$/, '').replace(/^\r?\n/, '');
}

/** SEARCH/REPLACE hunks for a merge-conflict edit. Git `=======` stays in SEARCH. */
export function parseConflictHunks(body: string): { search: string; replace: string }[] {
  const hunks: { search: string; replace: string }[] = [];
  const push = (search: string, replace: string) => {
    hunks.push({ search: stripEdges(search), replace: stripEdges(replace) });
  };
  const re = /<<<<<<<\s*SEARCH\s*\r?\n([\s\S]*?)\r?\n>>>>>>> REPLACE/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const split = splitOnLastEqualsLine(m[1]);
    if (split) push(split.search, split.replace);
  }
  if (!hunks.length) {
    const loose = /<<<<<<<\s*SEARCH\s*\r?\n?([\s\S]*?)>>>>>>> REPLACE/g;
    while ((m = loose.exec(body)) !== null) {
      const split = splitOnLastEqualsLine(m[1]);
      if (split) push(split.search, split.replace);
    }
  }
  return hunks;
}

/** Error text when a conflict edit must not be written. Null when the edit is acceptable. */
export function conflictEditRejection(opts: {
  before: string;
  after: string;
  replaceBodies: string[];
}): string | null {
  const markers = validateConflictEdit(opts);
  if (markers.isValid) return null;
  return markers.error ?? 'Invalid conflict markers.';
}
