/** AI tooling folders: rules, skills and agent config, not project code. */
export const denySegments: readonly string[] = [
  '.cursor',
  '.agents',
  '.claude',
  '.codex',
  '.gemini',
  '.opencode',
];

/**
 * Folder prefixes denied as a whole path. `skills` alone is too broad:
 * only the GitHub skills folder is an AI convention.
 */
export const denyPrefixes: readonly string[] = ['.github/skills'];

/** Instruction files indexed as markdown unless a folder is explicitly included. */
export const denyFileNames: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'CONTEXT.md',
  'GEMINI.md',
  '.cursorrules',
];

/** Exact workspace-relative instruction files. */
export const denyFilePaths: readonly string[] = ['.github/copilot-instructions.md'];
