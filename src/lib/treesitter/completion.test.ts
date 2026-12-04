import { describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { EditorState, Transaction } from '@codemirror/state';
import { completionSpan, parseMember } from './completion-span';
import { completionOption, treeSitterCompletionFor } from './completion-source';
import { completionsFor, matchCamelHump, type SymbolInfo, type SynNode } from './symbols';

function labels(languageId: string, prefix: string): string[] {
  return completionsFor(0, prefix, [], [], languageId).map((item) => item.label);
}

describe('stdlib completions', () => {
  it('offers frequent names that are not declared in the file', () => {
    expect(labels('php', 'array_')).toEqual(expect.arrayContaining(['array_map', 'array_filter']));
    expect(labels('python', 'pri')).toContain('print');
    expect(labels('go', 'app')).toContain('append');
    expect(labels('rust', 'prin')).toContain('println');
    expect(labels('javascript', 'fet')).toContain('fetch');
    expect(labels('typescript', 'fet')).toContain('fetch');
    expect(labels('tsx', 'fet')).toContain('fetch');
  });

  it('reuses the javascript list for typescript and the c list for cpp', () => {
    expect(labels('typescript', 'Rec')).toContain('Record');
    expect(labels('cpp', 'print')).toContain('printf');
    expect(labels('cpp', 'make_u')).toContain('make_unique');
    expect(labels('c', 'make_u')).not.toContain('make_unique');
  });

  it('ranks builtins above nothing and below a project symbol of the same name', () => {
    const declared: SymbolInfo = {
      name: 'array_map',
      kind: 'function',
      path: 'a.php',
      nameStart: 0,
      nameEnd: 9,
      startLine: 1,
      startColumn: 0,
      endLine: 1,
      endColumn: 9,
      scopeStart: 0,
      scopeEnd: 20,
      nodeStart: 0,
      nodeEnd: 20,
      topLevel: true,
    };
    const items = completionsFor(1, 'array_', [declared], [], 'php');
    const hits = items.filter((item) => item.label === 'array_map');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.boost).toBe(10);
    const builtin = completionsFor(0, 'array_ma', [], [], 'php').find((item) => item.label === 'array_map');
    expect(builtin?.type).toBe('function');
    expect(builtin?.boost).toBe(2);
  });

  it('completes keywords for languages that previously had none', () => {
    expect(labels('bash', 'th')).toContain('then');
    expect(labels('zig', 'f')).toContain('fn');
    expect(labels('kotlin', 'fu')).toContain('fun');
  });
});

describe('treeSitterCompletionFor', () => {
  it('returns the same source for a path so a result is not dropped', () => {
    expect(treeSitterCompletionFor('a.php')).toBe(treeSitterCompletionFor('a.php'));
    expect(treeSitterCompletionFor('a.php')).not.toBe(treeSitterCompletionFor('b.php'));
  });
});

describe('parseMember and completionSpan', () => {
  it('keeps a leading $ outside the replacement range', () => {
    expect(completionSpan(10, '$di')).toEqual({ from: 11, prefix: 'di' });
    expect(completionSpan(4, 'fetch')).toEqual({ from: 4, prefix: 'fetch' });
  });

  it('parses member access at large document offsets where text is a short slice', () => {
    const docSlice = '    $this->repository->';
    const parsed = parseMember(docSlice, 500);
    expect(parsed).toEqual({
      op: '->',
      prefix: '',
      receiver: '$this->repository',
      from: 500,
    });
  });

  it('parses chained property access and prefixes correctly', () => {
    expect(parseMember('$this->repository->', 20)).toEqual({
      op: '->',
      prefix: '',
      receiver: '$this->repository',
      from: 20,
    });
    expect(parseMember('this.service.user.get', 35)).toEqual({
      op: '.',
      prefix: 'get',
      receiver: 'this.service.user',
      from: 32,
    });
    expect(parseMember('$user->', 50)).toEqual({
      op: '->',
      prefix: '',
      receiver: '$user',
      from: 50,
    });
  });
});

describe('matchCamelHump', () => {
  it('matches snake_case and camelCase initials', () => {
    expect(matchCamelHump('am', 'array_map')).toBe(true);
    expect(matchCamelHump('ake', 'array_key_exists')).toBe(true);
    expect(matchCamelHump('dt', 'dirTimes')).toBe(true);
    expect(matchCamelHump('dt', '$dirTimes')).toBe(true);
    expect(matchCamelHump('rn', 'readNode')).toBe(true);
  });

  it('rejects non-matching humps and plain prefixes', () => {
    expect(matchCamelHump('xyz', 'array_map')).toBe(false);
    expect(matchCamelHump('arr', 'array_map')).toBe(false);
    expect(matchCamelHump('a', 'array_map')).toBe(false);
  });

  it('provides CamelHump completions in completionsFor with bonus boost', () => {
    const items = completionsFor(0, 'am', [], [], 'php');
    const am = items.find((i) => i.label === 'array_map');
    expect(am).toBeDefined();
    expect(am?.boost).toBe(14); // stdlib (2) + camelHump (12)
  });
});

describe('member access completion', () => {
  it('filters out global functions, keywords and variables after ->', () => {
    const symbols: SymbolInfo[] = [
      {
        name: 'testMethod',
        kind: 'method',
        path: 'a.php',
        nameStart: 20,
        nameEnd: 30,
        startLine: 2,
        startColumn: 10,
        endLine: 2,
        endColumn: 20,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 20,
        nodeEnd: 30,
        topLevel: false,
        container: 'TestClass',
      },
      {
        name: 'testVar',
        kind: 'variable',
        path: 'a.php',
        nameStart: 40,
        nameEnd: 47,
        startLine: 3,
        startColumn: 4,
        endLine: 3,
        endColumn: 11,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 40,
        nodeEnd: 47,
        topLevel: false,
      },
    ];

    const items = completionsFor(50, '', symbols, [], 'php', { op: '->', receiver: '$this' });
    const labels = items.map((i) => i.label);
    expect(labels).toContain('testMethod');
    expect(labels).not.toContain('testVar');
    expect(labels).not.toContain('array_map');
    expect(labels).not.toContain('if');
    expect(labels).not.toContain('return');
  });

  it('boosts target class members to 35 and isolates target class', () => {
    const symbols: SymbolInfo[] = [
      {
        name: 'save',
        kind: 'method',
        path: 'User.php',
        nameStart: 10,
        nameEnd: 14,
        startLine: 2,
        startColumn: 4,
        endLine: 2,
        endColumn: 8,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 10,
        nodeEnd: 14,
        topLevel: false,
        container: 'User',
      },
      {
        name: 'render',
        kind: 'method',
        path: 'View.php',
        nameStart: 10,
        nameEnd: 16,
        startLine: 2,
        startColumn: 4,
        endLine: 2,
        endColumn: 10,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 10,
        nodeEnd: 16,
        topLevel: false,
        container: 'View',
      },
      {
        name: 'BASE_SPEED',
        kind: 'constant',
        path: 'consts.ts',
        nameStart: 0,
        nameEnd: 10,
        startLine: 1,
        startColumn: 0,
        endLine: 1,
        endColumn: 10,
        scopeStart: 0,
        scopeEnd: 50,
        nodeStart: 0,
        nodeEnd: 50,
        topLevel: true,
      },
      {
        name: 'user',
        kind: 'variable',
        path: 'index.php',
        nameStart: 5,
        nameEnd: 9,
        startLine: 1,
        startColumn: 4,
        endLine: 1,
        endColumn: 8,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 5,
        nodeEnd: 9,
        topLevel: false,
        typeAnnotation: 'User',
      },
    ];

    const items = completionsFor(50, '', symbols, [], 'php', { op: '->', receiver: '$user' });
    const saveMethod = items.find((i) => i.label === 'save');
    const renderMethod = items.find((i) => i.label === 'render');
    const baseSpeed = items.find((i) => i.label === 'BASE_SPEED');

    expect(saveMethod?.boost).toBe(35);
    expect(renderMethod).toBeUndefined(); // strictly filtered out because target class User has matches
    expect(baseSpeed).toBeUndefined(); // constants without container are never included in member access
  });

  it('resolves chained property access $this->repository-> and shows only repository methods', () => {
    const symbols: SymbolInfo[] = [
      {
        name: 'repository',
        kind: 'property',
        path: 'Resolver.php',
        nameStart: 20,
        nameEnd: 30,
        startLine: 3,
        startColumn: 10,
        endLine: 3,
        endColumn: 20,
        scopeStart: 0,
        scopeEnd: 200,
        nodeStart: 20,
        nodeEnd: 30,
        topLevel: false,
        container: 'FrontendPathResolver',
        typeAnnotation: 'StorageOperationQueueRepositoryInterface',
      },
      {
        name: 'resolvePhysicalPath',
        kind: 'method',
        path: 'Resolver.php',
        nameStart: 50,
        nameEnd: 69,
        startLine: 7,
        startColumn: 10,
        endLine: 7,
        endColumn: 29,
        scopeStart: 0,
        scopeEnd: 200,
        nodeStart: 50,
        nodeEnd: 69,
        topLevel: false,
        container: 'FrontendPathResolver',
      },
      {
        name: 'enqueue',
        kind: 'method',
        path: 'QueueRepo.php',
        nameStart: 10,
        nameEnd: 17,
        startLine: 2,
        startColumn: 4,
        endLine: 2,
        endColumn: 11,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 10,
        nodeEnd: 17,
        topLevel: false,
        container: 'StorageOperationQueueRepositoryInterface',
      },
    ];

    const items = completionsFor(100, '', symbols, [], 'php', { op: '->', receiver: '$this->repository' });
    const labels = items.map((i) => i.label);
    expect(labels).toContain('enqueue');
    expect(labels).not.toContain('resolvePhysicalPath'); // should not show methods of FrontendPathResolver
  });

  it('strictly isolates target class methods and never shows foreign classes like ApplicationLogger or own class members', () => {
    const localSymbols: SymbolInfo[] = [
      {
        name: '__construct',
        kind: 'method',
        path: 'FrontendPathResolver.php',
        nameStart: 10,
        nameEnd: 21,
        startLine: 3,
        startColumn: 20,
        endLine: 3,
        endColumn: 31,
        scopeStart: 0,
        scopeEnd: 200,
        nodeStart: 10,
        nodeEnd: 200,
        topLevel: false,
        container: 'FrontendPathResolver',
      },
      {
        name: 'repository',
        kind: 'property',
        path: 'FrontendPathResolver.php',
        nameStart: 25,
        nameEnd: 35,
        startLine: 4,
        startColumn: 12,
        endLine: 4,
        endColumn: 22,
        scopeStart: 0,
        scopeEnd: 200,
        nodeStart: 25,
        nodeEnd: 35,
        topLevel: false,
        container: 'FrontendPathResolver',
        typeAnnotation: 'StorageOperationQueueRepositoryInterface',
      },
      {
        name: 'enabled',
        kind: 'property',
        path: 'FrontendPathResolver.php',
        nameStart: 40,
        nameEnd: 47,
        startLine: 5,
        startColumn: 12,
        endLine: 5,
        endColumn: 19,
        scopeStart: 0,
        scopeEnd: 200,
        nodeStart: 40,
        nodeEnd: 47,
        topLevel: false,
        container: 'FrontendPathResolver',
        typeAnnotation: 'bool',
      },
    ];

    const foreignExtras: SymbolInfo[] = [
      {
        name: 'fileObject',
        kind: 'property',
        path: 'ApplicationLogger.php',
        nameStart: 0,
        nameEnd: 10,
        startLine: 2,
        startColumn: 0,
        endLine: 2,
        endColumn: 10,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 0,
        nodeEnd: 100,
        topLevel: false,
        container: 'ApplicationLogger',
      },
      {
        name: 'addWriter',
        kind: 'method',
        path: 'ApplicationLogger.php',
        nameStart: 0,
        nameEnd: 9,
        startLine: 5,
        startColumn: 0,
        endLine: 5,
        endColumn: 9,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 0,
        nodeEnd: 100,
        topLevel: false,
        container: 'ApplicationLogger',
      },
      {
        name: 'config',
        kind: 'property',
        path: 'LogArchiveTask.php',
        nameStart: 0,
        nameEnd: 6,
        startLine: 3,
        startColumn: 0,
        endLine: 3,
        endColumn: 6,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 0,
        nodeEnd: 100,
        topLevel: false,
        container: 'LogArchiveTask',
      },
      {
        name: 'normalizeFilename',
        kind: 'method',
        path: 'ApplicationLoggerProcessor.php',
        nameStart: 0,
        nameEnd: 17,
        startLine: 8,
        startColumn: 0,
        endLine: 8,
        endColumn: 17,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 0,
        nodeEnd: 100,
        topLevel: false,
        container: 'ApplicationLoggerProcessor',
      },
      {
        name: 'findPendingOperations',
        kind: 'method',
        path: 'StorageOperationQueueRepositoryInterface.php',
        nameStart: 0,
        nameEnd: 21,
        startLine: 4,
        startColumn: 0,
        endLine: 4,
        endColumn: 21,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 0,
        nodeEnd: 100,
        topLevel: false,
        container: 'StorageOperationQueueRepositoryInterface',
      },
      {
        name: 'finishOperation',
        kind: 'method',
        path: 'StorageOperationQueueRepositoryInterface.php',
        nameStart: 0,
        nameEnd: 15,
        startLine: 6,
        startColumn: 0,
        endLine: 6,
        endColumn: 15,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 0,
        nodeEnd: 100,
        topLevel: false,
        container: 'StorageOperationQueueRepositoryInterface',
      },
    ];

    // 1. Without prefix ($this->repository->): should only show repository methods
    const allItems = completionsFor(100, '', localSymbols, foreignExtras, 'php', {
      op: '->',
      receiver: '$this->repository',
    });
    const allLabels = allItems.map((i) => i.label);
    expect(allLabels).toEqual(['findPendingOperations', 'finishOperation']);
    expect(allLabels).not.toContain('__construct');
    expect(allLabels).not.toContain('repository');
    expect(allLabels).not.toContain('enabled');
    expect(allLabels).not.toContain('fileObject');
    expect(allLabels).not.toContain('addWriter');
    expect(allLabels).not.toContain('config');
    expect(allLabels).not.toContain('normalizeFilename');

    // 2. With prefix 'fi' ($this->repository->fi): should match findPendingOperations and finishOperation
    const fiItems = completionsFor(100, 'fi', localSymbols, foreignExtras, 'php', {
      op: '->',
      receiver: '$this->repository',
    });
    const fiLabels = fiItems.map((i) => i.label);
    expect(fiLabels).toEqual(['findPendingOperations', 'finishOperation']);
    expect(fiLabels).not.toContain('fileObject');
    expect(fiLabels).not.toContain('config');
    expect(fiLabels).not.toContain('normalizeFilename');

    // 3. If target class has no known methods: must return empty, NEVER dump foreign classes!
    const emptyItems = completionsFor(100, '', localSymbols, foreignExtras.slice(0, 4), 'php', {
      op: '->',
      receiver: '$this->repository',
    });
    expect(emptyItems).toHaveLength(0);
  });
});

describe('graduated boost ranking', () => {
  it('ranks block variable > parameter > method on this > file function > stdlib > keyword > extras', () => {
    const symbols: SymbolInfo[] = [
      {
        name: 'localVar',
        kind: 'variable',
        path: 'a.php',
        nameStart: 10,
        nameEnd: 17,
        startLine: 2,
        startColumn: 4,
        endLine: 2,
        endColumn: 11,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 10,
        nodeEnd: 17,
        topLevel: false,
      },
      {
        name: 'paramVar',
        kind: 'parameter',
        path: 'a.php',
        nameStart: 5,
        nameEnd: 9,
        startLine: 1,
        startColumn: 10,
        endLine: 1,
        endColumn: 14,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 5,
        nodeEnd: 9,
        topLevel: false,
      },
      {
        name: 'fileFunc',
        kind: 'function',
        path: 'a.php',
        nameStart: 0,
        nameEnd: 8,
        startLine: 5,
        startColumn: 0,
        endLine: 5,
        endColumn: 8,
        scopeStart: 0,
        scopeEnd: 200,
        nodeStart: 0,
        nodeEnd: 200,
        topLevel: true,
      },
    ];
    const extras: SymbolInfo[] = [
      {
        name: 'remoteFunc',
        kind: 'function',
        path: 'b.php',
        nameStart: 0,
        nameEnd: 10,
        startLine: 1,
        startColumn: 0,
        endLine: 1,
        endColumn: 10,
        scopeStart: 0,
        scopeEnd: 50,
        nodeStart: 0,
        nodeEnd: 50,
        topLevel: true,
      },
    ];

    const items = completionsFor(50, '', symbols, extras, 'php');
    const localItem = items.find((i) => i.label === 'localVar');
    const paramItem = items.find((i) => i.label === 'paramVar');
    const fileItem = items.find((i) => i.label === 'fileFunc');
    const stdlibItem = items.find((i) => i.label === 'array_map');
    const keywordItem = items.find((i) => i.label === 'return');
    const remoteItem = items.find((i) => i.label === 'remoteFunc');

    expect(localItem?.boost).toBe(30);
    expect(paramItem?.boost).toBe(25);
    expect(fileItem?.boost).toBe(10);
    expect(stdlibItem?.boost).toBe(2);
    expect(keywordItem?.boost).toBe(0);
    expect(remoteItem?.boost).toBe(-5);

    expect(localItem!.boost!).toBeGreaterThan(paramItem!.boost!);
    expect(paramItem!.boost!).toBeGreaterThan(fileItem!.boost!);
    expect(fileItem!.boost!).toBeGreaterThan(stdlibItem!.boost!);
    expect(stdlibItem!.boost!).toBeGreaterThan(keywordItem!.boost!);
    expect(keywordItem!.boost!).toBeGreaterThan(remoteItem!.boost!);
  });
});

describe('boolean context boost', () => {
  it('boosts boolean variables by +15 in boolean context', () => {
    const symbols: SymbolInfo[] = [
      {
        name: 'flag',
        kind: 'variable',
        path: 'a.php',
        nameStart: 10,
        nameEnd: 14,
        startLine: 2,
        startColumn: 4,
        endLine: 2,
        endColumn: 8,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 10,
        nodeEnd: 14,
        topLevel: false,
      },
      {
        name: 'floor',
        kind: 'variable',
        path: 'a.php',
        nameStart: 20,
        nameEnd: 25,
        startLine: 3,
        startColumn: 4,
        endLine: 3,
        endColumn: 9,
        scopeStart: 0,
        scopeEnd: 100,
        nodeStart: 20,
        nodeEnd: 25,
        topLevel: false,
      },
    ];

    const condNode: SynNode = {
      type: 'parenthesized_expression',
      text: '($fl)',
      startIndex: 3,
      endIndex: 8,
      startPosition: { row: 0, column: 3 },
      endPosition: { row: 0, column: 8 },
      parent: null,
      namedChildCount: 0,
      childCount: 0,
      child: () => null,
      namedChild: () => null,
      childForFieldName: () => null,
      fieldNameForChild: () => null,
    };
    const ifNode: SynNode = {
      type: 'if_statement',
      text: 'if ($fl)',
      startIndex: 0,
      endIndex: 10,
      startPosition: { row: 0, column: 0 },
      endPosition: { row: 0, column: 8 },
      parent: null,
      namedChildCount: 1,
      childCount: 1,
      child: () => condNode,
      namedChild: () => condNode,
      childForFieldName: (name: string) => (name === 'condition' ? condNode : null),
      fieldNameForChild: () => null,
    };
    condNode.parent = ifNode;

    const inBool = completionsFor(5, 'fl', symbols, [], 'php', undefined, ifNode);
    const flagInBool = inBool.find((i) => i.label === 'flag');
    const floorInBool = inBool.find((i) => i.label === 'floor');
    expect(flagInBool?.boost).toBe(45); // 30 + 15
    expect(floorInBool?.boost).toBe(30);

    const normal = completionsFor(5, 'fl', symbols, [], 'php');
    const flagNormal = normal.find((i) => i.label === 'flag');
    expect(flagNormal?.boost).toBe(30);
  });
});

describe('context filtering', () => {
  it('filters out statements and variables in import statements', () => {
    const importNode: SynNode = {
      type: 'use_declaration',
      text: 'use App\\Models\\User;',
      startIndex: 0,
      endIndex: 21,
      startPosition: { row: 0, column: 0 },
      endPosition: { row: 0, column: 21 },
      parent: null,
      namedChildCount: 0,
      childCount: 0,
      child: () => null,
      namedChild: () => null,
      childForFieldName: () => null,
      fieldNameForChild: () => null,
    };
    const symbols: SymbolInfo[] = [
      {
        name: 'User',
        kind: 'class',
        path: 'User.php',
        nameStart: 0,
        nameEnd: 4,
        startLine: 1,
        startColumn: 0,
        endLine: 1,
        endColumn: 4,
        scopeStart: 0,
        scopeEnd: 50,
        nodeStart: 0,
        nodeEnd: 50,
        topLevel: true,
      },
      {
        name: 'myVar',
        kind: 'variable',
        path: 'a.php',
        nameStart: 0,
        nameEnd: 5,
        startLine: 1,
        startColumn: 0,
        endLine: 1,
        endColumn: 5,
        scopeStart: 0,
        scopeEnd: 50,
        nodeStart: 0,
        nodeEnd: 50,
        topLevel: false,
      },
    ];

    const items = completionsFor(5, '', symbols, [], 'php', undefined, importNode);
    const labels = items.map((i) => i.label);
    expect(labels).toContain('User');
    expect(labels).not.toContain('myVar');
    expect(labels).not.toContain('if');
    expect(labels).not.toContain('array_map');
  });

  it('filters out statements and variables in class body outside methods', () => {
    const classBodyNode: SynNode = {
      type: 'class_body',
      text: '{\n  \n}',
      startIndex: 0,
      endIndex: 6,
      startPosition: { row: 0, column: 0 },
      endPosition: { row: 2, column: 1 },
      parent: null,
      namedChildCount: 0,
      childCount: 0,
      child: () => null,
      namedChild: () => null,
      childForFieldName: () => null,
      fieldNameForChild: () => null,
    };

    const items = completionsFor(3, '', [], [], 'php', undefined, classBodyNode);
    const labels = items.map((i) => i.label);
    expect(labels).toContain('public');
    expect(labels).toContain('private');
    expect(labels).toContain('function');
    expect(labels).not.toContain('if');
    expect(labels).not.toContain('return');
  });
});

function applyAt(doc: string, from: number, to: number, type: string, label: string) {
  let state = EditorState.create({ doc, selection: { anchor: to } });
  const option = completionOption({ label, type });
  const apply = option.apply;
  if (typeof apply !== 'function') throw new Error('expected apply');
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Transaction | object) {
      state = spec instanceof Transaction ? spec.state : state.update(spec).state;
    },
  };
  apply(view as unknown as EditorView, option, from, to);
  return state;
}

describe('callable completion apply', () => {
  it('inserts parentheses and places the caret inside for a method', () => {
    const doc = '$repo->ad';
    const from = '$repo->'.length;
    const state = applyAt(doc, from, doc.length, 'method', 'add');
    expect(state.doc.toString()).toBe('$repo->add()');
    expect(state.selection.main.from).toBe('$repo->add('.length);
    expect(state.selection.main.to).toBe('$repo->add('.length);
  });

  it('inserts parentheses for a function', () => {
    const doc = 'array_m';
    const state = applyAt(doc, 0, doc.length, 'function', 'array_map');
    expect(state.doc.toString()).toBe('array_map()');
    expect(state.selection.main.head).toBe('array_map('.length);
  });

  it('does not add a second parenthesis when one is already there', () => {
    const doc = '$repo->ad()';
    const from = '$repo->'.length;
    const to = from + 2;
    const state = applyAt(doc, from, to, 'method', 'add');
    expect(state.doc.toString()).toBe('$repo->add()');
    expect(state.selection.main.head).toBe('$repo->add'.length);
  });

  it('leaves properties and variables as plain labels', () => {
    expect(completionOption({ label: 'db', type: 'property' }).apply).toBeUndefined();
    expect(completionOption({ label: 'repo', type: 'variable' }).apply).toBeUndefined();
  });
});
