import { get } from 'svelte/store';
import { currentCaret, recordJump, type JumpLocation } from '../editor/jump-history';
import { revealEditorLine } from '../editor/reveal';
import type { ProjectFs } from '../fs/workspace';
import { openFileTab } from '../fs/editor';
import { getWorkspace } from '../fs/store';
import { currentProjectKey } from '../stores/project-history';
import {
  mergeAutoload,
  parseAutoloadPsr4Php,
  parseComposerAutoload,
  resolveClassFiles,
  type Psr4Entry,
} from './autoload';
import {
  frameworkHitAt,
  isPhpPath,
  laravelViewPaths,
  phpDeclarationAt,
  phpImportedClassAt,
  phpMethodAt,
  resolveLaravelConfig,
  symfonyTemplatePaths,
} from './navigate';
import { frameworkPrefs } from './prefs';

let cacheKey: string | null = null;
let cacheMap: Psr4Entry[] | null = null;

export function clearAutoloadCache(): void {
  cacheKey = null;
  cacheMap = null;
}

async function readIfExists(fs: ProjectFs, rel: string): Promise<string | null> {
  if (!(await fs.exists(rel))) return null;
  return fs.readFile(rel);
}

async function loadAutoload(fs: ProjectFs): Promise<Psr4Entry[]> {
  const key = currentProjectKey() ?? '';
  if (cacheMap && cacheKey === key) return cacheMap;
  let fromJson: Psr4Entry[] = [];
  let fromPhp: Psr4Entry[] = [];
  try {
    if (await fs.exists('composer.json')) fromJson = parseComposerAutoload(await fs.readFile('composer.json'));
  } catch {
    fromJson = [];
  }
  try {
    if (await fs.exists('vendor/composer/autoload_psr4.php')) {
      fromPhp = parseAutoloadPsr4Php(await fs.readFile('vendor/composer/autoload_psr4.php'));
    }
  } catch {
    fromPhp = [];
  }
  cacheKey = key;
  cacheMap = mergeAutoload([fromJson, fromPhp]);
  return cacheMap;
}

async function openAt(
  from: string,
  target: string,
  line: number,
  column: number,
  origin: JumpLocation | null,
): Promise<void> {
  if (origin) recordJump(origin, { path: target, line, column });
  revealEditorLine(target, line, line, column, column + 1);
  if (target !== from) await openFileTab(target);
}

/**
 * Ctrl+click / F12 for an enabled Symfony or Laravel integration.
 * Returns false when the position is not a framework target, so the ordinary jump still runs.
 */
async function openClass(
  from: string,
  fqcn: string,
  fs: ProjectFs,
  origin: JumpLocation | null,
): Promise<boolean> {
  const candidates = resolveClassFiles(fqcn, await loadAutoload(fs));
  for (const rel of candidates) {
    try {
      if (!(await fs.exists(rel))) continue;
      const at = phpDeclarationAt(await fs.readFile(rel), fqcn);
      await openAt(from, rel, at.line, at.column, origin);
      return true;
    } catch {
      /* try the next directory */
    }
  }
  return false;
}

export async function tryFrameworkJump(
  path: string,
  doc: string,
  pos: number,
  origin?: JumpLocation | null,
): Promise<boolean> {
  const from = origin === undefined ? currentCaret() : origin;
  const fs = getWorkspace();
  if (!fs) return false;
  // `use Illuminate\Http\Request` then a bare `Request`. Does not depend on the framework checkbox.
  if (isPhpPath(path)) {
    const imported = phpImportedClassAt(doc, pos);
    if (imported && (await openClass(path, imported, fs, from))) return true;
  }
  const hit = frameworkHitAt(doc, pos, path, get(frameworkPrefs));
  if (!hit) return false;

  if (hit.kind === 'laravel-auth') {
    // `auth()` is AuthFactory|Guard. The method usually lives on only one of these contracts.
    const files = [
      'vendor/laravel/framework/src/Illuminate/Contracts/Auth/Guard.php',
      'vendor/laravel/framework/src/Illuminate/Contracts/Auth/StatefulGuard.php',
      'vendor/laravel/framework/src/Illuminate/Contracts/Auth/Factory.php',
    ];
    for (const rel of files) {
      try {
        if (!(await fs.exists(rel))) continue;
        const at = phpMethodAt(await fs.readFile(rel), hit.method);
        if (!at) continue;
        await openAt(path, rel, at.line, at.column, from);
        return true;
      } catch {
        /* try the next contract */
      }
    }
    return false;
  }

  if (hit.kind === 'class') return openClass(path, hit.fqcn, fs, from);

  if (hit.kind === 'laravel-config') {
    const found = await resolveLaravelConfig(hit.key, (rel) => readIfExists(fs, rel));
    if (!found) return false;
    await openAt(path, found.path, found.line, found.column, from);
    return true;
  }

  const candidates =
    hit.kind === 'symfony-template' ? symfonyTemplatePaths(hit.name) : laravelViewPaths(hit.name);
  for (const rel of candidates) {
    try {
      if (!(await fs.exists(rel))) continue;
      await openAt(path, rel, 1, 0, from);
      return true;
    } catch {
      /* missing template */
    }
  }
  return false;
}
