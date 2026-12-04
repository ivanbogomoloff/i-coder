import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import Parser from 'web-tree-sitter';
import { collectSymbols, renameSpans, type SynNode } from './symbols';
import type { RenameSpansResult } from './types';

const require = createRequire(import.meta.url);
const wasmRoot = path.join(path.dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');

const parsers = new Map<string, Parser>();

async function language(id: string, file: string): Promise<Parser> {
  const cached = parsers.get(id);
  if (cached) return cached;
  const lang = await Parser.Language.load(path.join(wasmRoot, file));
  const parser = new Parser();
  parser.setLanguage(lang);
  parsers.set(id, parser);
  return parser;
}

function at(source: string, needle: string, nth = 0): number {
  let from = 0;
  for (let i = 0; i <= nth; i++) {
    const found = source.indexOf(needle, from);
    if (found < 0) throw new Error(`missing ${needle}`);
    if (i === nth) return found;
    from = found + needle.length;
  }
  return 0;
}

function texts(source: string, result: RenameSpansResult | null): string[] {
  if (!result || !('spans' in result)) return [];
  return result.spans.map((span) => source.slice(span.from, span.to));
}

beforeAll(async () => {
  await Parser.init();
});

describe('renameSpans', () => {
  it('renames a local and leaves the shadowed binding', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const source = [
      'function outer() {',
      '  const value = 1;',
      '  function inner() {',
      '    const value = 2;',
      '    return value;',
      '  }',
      '  return value;',
      '}',
    ].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'a.js');
    const inner = renameSpans(root, at(source, 'return value') + 'return '.length, 'a.js', symbols, () => []);
    expect(inner && 'spans' in inner && inner.kind).toBe('constant');
    expect(texts(source, inner)).toEqual(['value', 'value']);
    expect(inner && 'spans' in inner && source.slice(0, inner.spans[0].from)).toContain('function inner');
    if (!inner || !('scope' in inner)) throw new Error('missing scope');
    const innerFn = source.indexOf('function inner');
    const outerReturn = source.lastIndexOf('return value');
    expect(inner.scope.from).toBeGreaterThanOrEqual(innerFn);
    expect(inner.scope.from).toBeLessThan(at(source, 'const value = 2'));
    expect(inner.scope.to).toBeGreaterThan(at(source, 'return value'));
    expect(inner.scope.to).toBeLessThanOrEqual(outerReturn);

    const outer = renameSpans(root, at(source, 'return value', 1) + 'return '.length, 'a.js', symbols, () => []);
    expect(texts(source, outer)).toEqual(['value', 'value']);
    expect(outer && 'spans' in outer && outer.spans[0].from).toBe(at(source, 'const value') + 'const '.length);
    tree.delete();
  });

  it('renames a method and its this-call, not a same-named function', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const source = [
      'class Box {',
      '  value() { return 1; }',
      '  run() { return this.value(); }',
      '}',
      'function value() { return 2; }',
    ].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const hit = renameSpans(
      root,
      at(source, 'this.value') + 'this.'.length,
      'a.js',
      collectSymbols(root, 'a.js'),
      () => [],
    );
    expect(hit && 'spans' in hit && hit.kind).toBe('method');
    expect(texts(source, hit)).toEqual(['value', 'value']);
    expect(hit && 'spans' in hit && hit.spans.every((span) => span.from < at(source, 'function value'))).toBe(true);
    tree.delete();
  });

  it('renames a php variable without the dollar and skips a string', async () => {
    const parser = await language('php', 'tree-sitter-php.wasm');
    const source = ['<?php', 'function f() {', '  $name = 1;', "  $label = 'name';", '  return $name;', '}'].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const hit = renameSpans(root, at(source, 'return $name') + 'return $'.length, 'a.php', collectSymbols(root, 'a.php'), () => []);
    expect(hit && 'spans' in hit && hit.name).toBe('name');
    expect(texts(source, hit)).toEqual(['name', 'name']);
    for (const span of hit && 'spans' in hit ? hit.spans : []) {
      expect(source[span.from - 1]).toBe('$');
      expect(source.slice(span.from, span.to)).toBe('name');
    }
    tree.delete();
  });

  it('renames a php method through self:: and Class::', async () => {
    const parser = await language('php', 'tree-sitter-php.wasm');
    const source = [
      '<?php',
      'class A {',
      '  public function name() {',
      '    return self::name();',
      '  }',
      '}',
      'A::name();',
    ].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const hit = renameSpans(root, at(source, 'function name') + 'function '.length, 'A.php', collectSymbols(root, 'A.php'), () => []);
    expect(hit && 'spans' in hit && hit.kind).toBe('method');
    expect(texts(source, hit)).toEqual(['name', 'name', 'name']);
    tree.delete();
  });

  it('keeps an import alias local and refuses a bare import', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const alias = "import { foo as bar } from './b';\nbar();\n";
    const aliasTree = parser.parse(alias);
    const aliasRoot = aliasTree.rootNode as unknown as SynNode;
    const aliasHit = renameSpans(aliasRoot, at(alias, 'bar();'), 'src/a.js', collectSymbols(aliasRoot, 'src/a.js'), () => []);
    expect(texts(alias, aliasHit)).toEqual(['bar', 'bar']);
    expect(aliasHit && 'spans' in aliasHit && alias.slice(aliasHit.spans[0].from, aliasHit.spans[0].to)).toBe('bar');

    const bare = "import { foo } from './b';\nfoo();\n";
    const bareTree = parser.parse(bare);
    const bareRoot = bareTree.rootNode as unknown as SynNode;
    const bareHit = renameSpans(bareRoot, at(bare, 'foo();'), 'src/a.js', collectSymbols(bareRoot, 'src/a.js'), () => []);
    expect(bareHit).toEqual({ crossFile: true, name: 'foo' });
    aliasTree.delete();
    bareTree.delete();
  });

  it('uses javascript string indexes after a multibyte comment', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const source = '// функция\nfunction hello() {\n  return hello();\n}\n';
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const hit = renameSpans(root, at(source, 'return hello') + 'return '.length, 'a.js', collectSymbols(root, 'a.js'), () => []);
    expect(texts(source, hit)).toEqual(['hello', 'hello']);
    expect(hit && 'spans' in hit && hit.spans[0].from).toBe(source.indexOf('hello'));
    tree.delete();
  });

  it('marks a call whose definition is in another file', async () => {
    const parser = await language('go', 'tree-sitter-go.wasm');
    const use = 'package p\nfunc main() { Hello() }\n';
    const def = 'package p\nfunc Hello() {}\n';
    const useTree = parser.parse(use);
    const defTree = parser.parse(def);
    const remote = collectSymbols(defTree.rootNode as unknown as SynNode, 'hello.go');
    const hit = renameSpans(
      useTree.rootNode as unknown as SynNode,
      at(use, 'Hello()'),
      'main.go',
      collectSymbols(useTree.rootNode as unknown as SynNode, 'main.go'),
      (name) => remote.filter((symbol) => symbol.name === name),
    );
    expect(hit).toEqual({ crossFile: true, name: 'Hello' });
    useTree.delete();
    defTree.delete();
  });

  it('refuses keywords and this', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const source = 'class Box { run() { return this; } }';
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'a.js');
    expect(renameSpans(root, at(source, 'return'), 'a.js', symbols, () => [])).toBeNull();
    expect(renameSpans(root, at(source, 'this'), 'a.js', symbols, () => [])).toBeNull();
    tree.delete();
  });
});
