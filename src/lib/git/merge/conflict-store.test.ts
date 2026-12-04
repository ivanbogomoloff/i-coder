import { get } from 'svelte/store';
import { afterEach, describe, expect, it } from 'vitest';
import { openFiles } from '../../fs/editor';
import { fsStore, gitignoreStore, type AnyWorkspaceFs } from '../../fs/store';
import { createGitIgnoreMatcher, emptyGitIgnoreMatcher, parseGitignore } from '../../llm/gitignore';
import { MAX_INDEX_FILE_BYTES } from '../../search/search-filter';
import {
  closeMergeResolver,
  conflictCounts,
  conflictFiles,
  listConflictCandidates,
  scanConflicts,
} from './conflict-store';

const MARKER = ['<<<<<<< HEAD', 'mine', '=======', 'theirs', '>>>>>>> other'].join('\n');

function treeFs(files: Record<string, string>): {
  listChildNames(relPath?: string): Promise<{ name: string; kind: 'file' | 'directory' }[]>;
} {
  return {
    async listChildNames(relPath = '') {
      const prefix = relPath ? `${relPath}/` : '';
      const seen = new Map<string, 'file' | 'directory'>();
      for (const path of Object.keys(files)) {
        if (relPath && !path.startsWith(prefix)) continue;
        const rest = prefix ? path.slice(prefix.length) : path;
        if (!rest) continue;
        const slash = rest.indexOf('/');
        if (slash < 0) seen.set(rest, 'file');
        else if (!seen.has(rest.slice(0, slash))) seen.set(rest.slice(0, slash), 'directory');
      }
      return [...seen].map(([name, kind]) => ({ name, kind }));
    },
  };
}

describe('listConflictCandidates', () => {
  afterEach(() => {
    gitignoreStore.set(emptyGitIgnoreMatcher());
  });

  it('includes lock files, skips .git and paths from .gitignore', async () => {
    gitignoreStore.set(createGitIgnoreMatcher(parseGitignore('vendor/\n'), true));
    const paths = await listConflictCandidates(
      treeFs({
        'composer.lock': MARKER,
        'package-lock.json': '{}',
        'src/App.php': '<?php',
        'vendor/pkg/Foo.php': MARKER,
        '.git/HEAD': 'ref: refs/heads/main',
        '.git/config': '',
      }),
    );
    expect(paths.sort()).toEqual(['composer.lock', 'package-lock.json', 'src/App.php']);
  });
});

describe('scanConflicts', () => {
  const prevFs = get(fsStore);
  const prevOpen = get(openFiles);

  afterEach(() => {
    fsStore.set(prevFs);
    openFiles.set(prevOpen);
    gitignoreStore.set(emptyGitIgnoreMatcher());
    closeMergeResolver();
  });

  it('reports markers in composer.lock, skips gitignored trees, binary and oversized files', async () => {
    gitignoreStore.set(createGitIgnoreMatcher(parseGitignore('vendor/\n'), true));
    const files: Record<string, string> = {
      'composer.lock': MARKER,
      'vendor/pkg/Foo.php': MARKER,
      'src/App.php': '<?php\n',
      'blob.bin': `ELF\u0000${MARKER}`,
      'huge.lock': MARKER,
      '.git/MERGE_HEAD': MARKER,
    };
    const fs = treeFs(files);
    fsStore.set({
      ...fs,
      readFile: async (path: string) => {
        if (!(path in files)) throw new Error(`missing ${path}`);
        return files[path];
      },
      fileStat: async (path: string) => ({
        size: path === 'huge.lock' ? MAX_INDEX_FILE_BYTES + 1 : files[path].length,
        mtimeMs: 0,
      }),
    } as unknown as AnyWorkspaceFs);
    openFiles.set([]);

    await scanConflicts();

    expect(get(conflictFiles)).toEqual(['composer.lock']);
    expect(get(conflictCounts)).toEqual({ 'composer.lock': 1 });
  });
});
