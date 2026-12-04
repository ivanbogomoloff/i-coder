import { describe, expect, it } from 'vitest';
import { enclosingAt, type SymbolInfo } from '../treesitter/symbols';

function sym(partial: Partial<SymbolInfo> & Pick<SymbolInfo, 'name' | 'kind'>): SymbolInfo {
  return {
    path: 'a.php',
    name: partial.name,
    kind: partial.kind,
    nameStart: partial.nameStart ?? 0,
    nameEnd: partial.nameEnd ?? partial.name.length,
    startLine: 1,
    startColumn: 0,
    endLine: 1,
    endColumn: 1,
    scopeStart: partial.scopeStart ?? 0,
    scopeEnd: partial.scopeEnd ?? 100,
    nodeStart: partial.nodeStart ?? 0,
    nodeEnd: partial.nodeEnd ?? 100,
    topLevel: partial.topLevel ?? false,
    container: partial.container,
  };
}

describe('enclosingAt', () => {
  it('returns class and innermost method', () => {
    const local = [
      sym({ name: 'Calc', kind: 'class', nodeStart: 0, nodeEnd: 200 }),
      sym({
        name: 'add',
        kind: 'method',
        container: 'Calc',
        nodeStart: 20,
        nodeEnd: 80,
      }),
      sym({
        name: 'mul',
        kind: 'method',
        container: 'Calc',
        nodeStart: 90,
        nodeEnd: 150,
      }),
    ];
    expect(enclosingAt(local, 40)).toEqual({ className: 'Calc', methodName: 'add' });
    expect(enclosingAt(local, 100)).toEqual({ className: 'Calc', methodName: 'mul' });
    expect(enclosingAt(local, 180)).toEqual({ className: 'Calc', methodName: '' });
  });
});
