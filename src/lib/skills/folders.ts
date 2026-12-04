export const DEFAULT_SKILL_FOLDERS = [
  '.agents/skills/',
  '.cursor/skills/',
  '.claude/skills/',
  '.codex/skills/',
  '.github/skills/',
  '.gemini/skills/',
  '.opencode/skills/',
  '~/.agents/skills/',
  '~/.cursor/skills/',
  '~/.claude/skills/',
  '~/.codex/skills/',
  '~/.copilot/skills/',
  '~/.gemini/skills/',
  '~/.config/opencode/skills/',
].join('\n');

/** Previous default before multi-tool skill folders were added. */
const LEGACY_DEFAULT_FOLDERS = ['.agents/skills', '~/.agents/skills'];

export type SkillRoot = {
  raw: string;
  source: 'project' | 'personal';
};

function folderFingerprint(lines: string[]): string {
  return lines
    .map((line) => line.replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter(Boolean)
    .join('\n');
}

/** One path per line. A leading ~ is a desktop home path; anything else is project-relative. */
export function normalizeSkillFolders(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_SKILL_FOLDERS;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (folderFingerprint(lines) === folderFingerprint(LEGACY_DEFAULT_FOLDERS)) {
    return DEFAULT_SKILL_FOLDERS;
  }
  return lines.join('\n');
}

export function parseSkillFolders(raw: string): { roots: SkillRoot[]; rejected: string[] } {
  const roots: SkillRoot[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const line of normalizeSkillFolders(raw).split('\n')) {
    if (!line) continue;
    const normalized = line.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalized.startsWith('~')) {
      if (normalized.includes('..')) {
        rejected.push(normalized);
        continue;
      }
      const key = `personal:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      roots.push({ raw: normalized, source: 'personal' });
      continue;
    }
    const parts = normalized.split('/').filter((part) => part && part !== '.');
    if (!parts.length || parts.some((part) => part === '..')) {
      rejected.push(normalized);
      continue;
    }
    const path = parts.join('/');
    const key = `project:${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push({ raw: path, source: 'project' });
  }
  return { roots, rejected };
}
