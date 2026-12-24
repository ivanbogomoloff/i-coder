import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import {
  dropGitHistoryIfMissing,
  gitHistoryTarget,
  gitHistoryVisible,
  remapGitHistoryPath,
  type GitHistoryTarget,
} from './repo';

const fileTarget: GitHistoryTarget = {
  kind: 'file',
  path: 'app.ts',
  projectKey: 'local:review',
};

describe('gitHistoryVisible', () => {
  it('shows history only for the active file of the same project', () => {
    expect(
      gitHistoryVisible(fileTarget, { projectKey: 'local:review', activePath: 'app.ts' }),
    ).toBe(true);
  });

  it('hides history on another file tab', () => {
    expect(
      gitHistoryVisible(fileTarget, { projectKey: 'local:review', activePath: 'HEAD' }),
    ).toBe(false);
  });

  it('hides history in another project even if the path matches', () => {
    expect(
      gitHistoryVisible(fileTarget, { projectKey: 'local:other', activePath: 'app.ts' }),
    ).toBe(false);
  });

  it('hides history when there is no target, project, or active file', () => {
    expect(gitHistoryVisible(null, { projectKey: 'local:review', activePath: 'app.ts' })).toBe(false);
    expect(gitHistoryVisible(fileTarget, { projectKey: null, activePath: 'app.ts' })).toBe(false);
    expect(gitHistoryVisible(fileTarget, { projectKey: 'local:review', activePath: null })).toBe(false);
  });
});

describe('git history tab lifecycle', () => {
  beforeEach(() => {
    gitHistoryTarget.set(fileTarget);
  });

  it('keeps history while the file tab stays open', () => {
    dropGitHistoryIfMissing(['app.ts', 'HEAD']);
    expect(get(gitHistoryTarget)).toEqual(fileTarget);
  });

  it('clears history after the file tab is closed', () => {
    dropGitHistoryIfMissing(['HEAD']);
    expect(get(gitHistoryTarget)).toBeNull();
  });

  it('renames the history path with the file', () => {
    remapGitHistoryPath('app.ts', 'src/app.ts');
    expect(get(gitHistoryTarget)).toEqual({ ...fileTarget, path: 'src/app.ts' });
  });
});
