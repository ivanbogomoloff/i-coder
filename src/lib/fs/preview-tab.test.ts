import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { ui } from '../stores/app';
import {
  closeFileTab,
  closePathsUnder,
  getActiveFilePath,
  isVirtualTab,
  openFiles,
  remapOpenPaths,
} from './editor';
import {
  auxFileTabPath,
  htmlPreviewTabId,
  isAuxFileTab,
  mdPreviewTabId,
  remapAuxFileTabId,
  vizSelTabId,
  vizSelTabRange,
  vizTabId,
} from './preview-tab';

describe('preview and viz tab ids', () => {
  it('round-trips markdown, html and visualization ids', () => {
    expect(auxFileTabPath(mdPreviewTabId('docs/readme.md'))).toBe('docs/readme.md');
    expect(auxFileTabPath(htmlPreviewTabId('index.html'))).toBe('index.html');
    expect(auxFileTabPath(vizTabId('src/a.ts'))).toBe('src/a.ts');
    const sel = vizSelTabId('src/a.ts', 10, 4);
    expect(vizSelTabRange(sel)).toEqual({ path: 'src/a.ts', from: 4, to: 10 });
    expect(isVirtualTab(mdPreviewTabId('a.md'))).toBe(true);
    expect(isAuxFileTab('a.md')).toBe(false);
  });

  it('keeps a path that contains a colon in a selection tab', () => {
    const id = vizSelTabId('odd:name.ts', 1, 8);
    expect(vizSelTabRange(id)?.path).toBe('odd:name.ts');
  });

  it('renames preview tabs with their source file', () => {
    expect(remapAuxFileTabId(mdPreviewTabId('docs/a.md'), 'docs/a.md', 'docs/b.md')).toBe(
      mdPreviewTabId('docs/b.md'),
    );
    expect(remapAuxFileTabId(vizTabId('src/a.ts'), 'src', 'lib')).toBe(vizTabId('lib/a.ts'));
  });
});

describe('preview tab lifecycle', () => {
  beforeEach(() => {
    openFiles.set([
      { path: 'readme.md', content: '# Hi', dirty: false, encoding: 'utf-8', eol: 'lf' },
      { path: 'src/a.ts', content: 'fn()', dirty: false, encoding: 'utf-8', eol: 'lf' },
    ]);
    ui.set({
      ...get(ui),
      openTabs: ['readme.md', mdPreviewTabId('readme.md'), vizTabId('src/a.ts')],
      activeTab: mdPreviewTabId('readme.md'),
      split: null,
      focusedPane: 'main',
      editorVisible: true,
    });
  });

  it('treats a preview tab as the source file for the active path', () => {
    expect(getActiveFilePath()).toBe('readme.md');
  });

  it('keeps the source buffer after the source tab closes', () => {
    closeFileTab('readme.md');
    expect(get(ui).openTabs).toContain(mdPreviewTabId('readme.md'));
    expect(get(openFiles).some((file) => file.path === 'readme.md')).toBe(true);
  });

  it('unloads the source buffer after the last preview tab closes', () => {
    closeFileTab('readme.md');
    closeFileTab(mdPreviewTabId('readme.md'));
    expect(get(openFiles).some((file) => file.path === 'readme.md')).toBe(false);
  });

  it('renames and deletes preview tabs with the file', () => {
    remapOpenPaths('readme.md', 'docs/readme.md');
    expect(get(ui).openTabs).toContain(mdPreviewTabId('docs/readme.md'));
    closePathsUnder('docs/readme.md');
    expect(get(ui).openTabs).not.toContain(mdPreviewTabId('docs/readme.md'));
  });
});
