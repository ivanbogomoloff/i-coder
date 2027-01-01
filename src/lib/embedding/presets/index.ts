import {
  denyFileNames as aiDenyFileNames,
  denyFilePaths as aiDenyFilePaths,
  denyPrefixes as aiDenyPrefixes,
  denySegments as aiDeny,
} from './ai';
import { denySegments as goDeny } from './go';
import { denySegments as phpDeny } from './php';
import { denySegments as pythonDeny } from './python';
import { denySegments as typescriptDeny } from './typescript';
import { denySegments as yamlDeny } from './yaml';

/** Folder names that never hold project code, whatever the language. */
const GENERIC_DENY: readonly string[] = ['var', 'log', 'logs', 'cache', 'tmp', 'temp', 'node_modules', '.git'];

/**
 * Preset for new projects. A path segment in this set excludes the folder and its subtree,
 * unless the user sets an explicit `include: true` on that folder or a child.
 * Per-language lists are merged: a folder named `vendor` is denied in any project.
 */
export const PRESET_DENY_SEGMENTS: ReadonlySet<string> = new Set([
  ...GENERIC_DENY,
  ...phpDeny,
  ...typescriptDeny,
  ...goDeny,
  ...pythonDeny,
  ...yamlDeny,
  ...aiDeny,
]);

/** Denied folder prefixes, for paths whose last segment is too generic to ban everywhere. */
export const PRESET_DENY_PREFIXES: readonly string[] = [...aiDenyPrefixes];

/** Instruction file names excluded unless an ancestor folder is explicitly included. */
export const PRESET_DENY_FILE_NAMES: ReadonlySet<string> = new Set(aiDenyFileNames);

/** Exact instruction file paths excluded unless an ancestor folder is explicitly included. */
export const PRESET_DENY_FILE_PATHS: ReadonlySet<string> = new Set(aiDenyFilePaths);
