import { describe, expect, it } from 'vitest';
import { acceptedRenameName, defaultRenameScope, referenceOffsets, renameFieldState, renameScopesFor, spansInScope } from './rename';

describe('renameFieldState', () => {
  it('treats the current name as unchanged and rejects a bad token', () => {
    expect(renameFieldState('value', 'value')).toBe('same');
    expect(renameFieldState('  ', 'value')).toBe('empty');
    expect(renameFieldState('1name', 'value')).toBe('invalid');
    expect(renameFieldState('next', 'value')).toBe('ok');
    expect(acceptedRenameName('$next', 'value')).toBe('next');
    expect(acceptedRenameName('$value', 'value')).toBeNull();
  });
});

describe('defaultRenameScope', () => {
  const scope = { from: 10, to: 40 };

  it('picks the declaration scope when every reference sits inside it', () => {
    expect(defaultRenameScope([{ path: 'a.php', offset: 12 }], 'a.php', scope)).toBe('visibility');
    expect(defaultRenameScope([], 'a.php', scope)).toBe('visibility');
  });

  it('picks the file when a same-file reference falls outside the declaration', () => {
    expect(
      defaultRenameScope(
        [
          { path: 'a.php', offset: 12 },
          { path: 'a.php', offset: 80 },
        ],
        'a.php',
        scope,
      ),
    ).toBe('file');
  });

  it('picks the project when any reference is in another file', () => {
    expect(
      defaultRenameScope(
        [
          { path: 'a.php', offset: 12 },
          { path: 'b.php', offset: 0 },
        ],
        'a.php',
        scope,
      ),
    ).toBe('project');
    expect(defaultRenameScope([{ path: 'b.php', offset: 0 }], 'a.php', null)).toBe('project');
  });

  it('picks the file when the declaration scope is unknown and every reference is local', () => {
    expect(defaultRenameScope([{ path: 'a.php', offset: 4 }], 'a.php', null)).toBe('file');
    expect(defaultRenameScope([], 'a.php', null)).toBe('file');
  });
});

describe('renameScopesFor', () => {
  it('hides file and project without a language server', () => {
    expect(renameScopesFor({ lsp: false, scope: { from: 0, to: 10 } })).toEqual(['visibility']);
  });

  it('offers the declaration scope only when its bounds are known', () => {
    expect(renameScopesFor({ lsp: true, scope: { from: 0, to: 10 } })).toEqual(['visibility', 'file', 'project']);
    expect(renameScopesFor({ lsp: true, scope: null })).toEqual(['file', 'project']);
  });
});

describe('spansInScope', () => {
  it('drops a span outside the declaration and keeps one inside', () => {
    const spans = [
      { from: 12, to: 18 },
      { from: 80, to: 86 },
    ];
    expect(spansInScope(spans, { from: 10, to: 40 })).toEqual([{ from: 12, to: 18 }]);
    expect(spansInScope(spans, null)).toEqual(spans);
  });
});

describe('referenceOffsets', () => {
  it('converts a same-file location and ignores the column of another file', () => {
    const text = 'й\nvalue';
    expect(
      referenceOffsets(
        [
          { path: 'a.php', line: 2, column: 0 },
          { path: 'b.php', line: 4, column: 3 },
        ],
        'a.php',
        text,
      ),
    ).toEqual([
      { path: 'a.php', offset: text.indexOf('value') },
      { path: 'b.php', offset: 0 },
    ]);
  });
});
