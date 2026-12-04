import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import Parser from 'web-tree-sitter';
import { languageIdForPath, resolveModulePath } from './languages';
import { completionSpan } from './completion-span';
import { collectSymbols, completionsFor, resolveDefinition, type SynNode } from './symbols';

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

beforeAll(async () => {
  await Parser.init();
});

describe('languageIdForPath', () => {
  it('maps source extensions to tree-sitter grammars', () => {
    expect(languageIdForPath('src/App.tsx')).toBe('tsx');
    expect(languageIdForPath('lib/main.go')).toBe('go');
    expect(languageIdForPath('app/User.php')).toBe('php');
    expect(languageIdForPath('pkg/main.py')).toBe('python');
    expect(languageIdForPath('src/lib.rs')).toBe('rust');
    expect(languageIdForPath('docker/php/docker-entrypoint.sh')).toBe('bash');
    expect(languageIdForPath('README.md')).toBeNull();
  });
});

describe('bash wasm', () => {
  it('parses test operators without crashing (tree-sitter-wasms bash is broken here)', async () => {
    const bashRoot = path.dirname(require.resolve('tree-sitter-bash/package.json'));
    const lang = await Parser.Language.load(path.join(bashRoot, 'tree-sitter-bash.wasm'));
    const parser = new Parser();
    parser.setLanguage(lang);
    const source = [
      '#!/bin/sh',
      'if [ "${1#-}" != "$1" ]; then',
      '  set -- php-fpm "$@"',
      'fi',
      'case $x in',
      '  a) echo a;;',
      'esac',
      '',
    ].join('\n');
    const tree = parser.parse(source);
    expect(tree.rootNode.type).toBe('program');
    expect(tree.rootNode.hasError).toBe(false);
    tree.delete();
  });
});

describe('resolveModulePath', () => {
  const has = (file: string) => file === 'src/lib/foo.ts' || file === 'src/mod/index.ts';

  it('resolves relative specifiers and extension swaps', () => {
    expect(resolveModulePath('src/app.ts', './lib/foo', has)).toBe('src/lib/foo.ts');
    expect(resolveModulePath('src/app.ts', './lib/foo.js', has)).toBe('src/lib/foo.ts');
    expect(resolveModulePath('src/app.ts', './mod', has)).toBe('src/mod/index.ts');
    expect(resolveModulePath('src/app.ts', 'react', has)).toBeNull();
  });
});

describe('resolveDefinition', () => {
  it('jumps to a javascript function and prefers the inner binding', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const source = [
      'function foo() { return 1; }',
      'function outer() {',
      '  const foo = 2;',
      '  return foo;',
      '}',
      'foo();',
    ].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'a.js');
    const local = resolveDefinition(root, at(source, 'return foo') + 'return '.length, 'a.js', symbols, () => [], () => false);
    expect(local?.kind).toBe('constant');
    expect(local?.startLine).toBe(3);
    const call = resolveDefinition(root, at(source, 'foo();'), 'a.js', symbols, () => [], () => false);
    expect(call?.kind).toBe('function');
    expect(call?.startLine).toBe(1);
    tree.delete();
  });

  it('jumps to a method on this', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const source = 'class C { m() { this.m(); } }';
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'a.js');
    const hit = resolveDefinition(root, at(source, 'this.m()') + 'this.'.length, 'a.js', symbols, () => [], () => false);
    expect(hit?.kind).toBe('method');
    expect(hit?.name).toBe('m');
    expect(hit?.startLine).toBe(1);
    tree.delete();
  });

  it('follows a relative import to the exported function', async () => {
    const parser = await language('javascript', 'tree-sitter-javascript.wasm');
    const importer = "import { foo as bar } from './b';\nbar();\n";
    const exported = 'export function foo() { return 1; }\n';
    const importerTree = parser.parse(importer);
    const exportedTree = parser.parse(exported);
    const importerRoot = importerTree.rootNode as unknown as SynNode;
    const exportedRoot = exportedTree.rootNode as unknown as SynNode;
    const local = collectSymbols(importerRoot, 'src/a.js');
    const remote = collectSymbols(exportedRoot, 'src/b.js');
    const hit = resolveDefinition(
      importerRoot,
      at(importer, 'bar();'),
      'src/a.js',
      local,
      (name) => remote.filter((symbol) => symbol.name === name),
      (file) => file === 'src/b.js',
    );
    expect(hit?.path).toBe('src/b.js');
    expect(hit?.kind).toBe('function');
    expect(hit?.name).toBe('foo');
    importerTree.delete();
    exportedTree.delete();
  });

  it('jumps to a php method and a python function after a multibyte prefix', async () => {
    const phpParser = await language('php', 'tree-sitter-php.wasm');
    const php = '<?php\nclass A { public function name() { return $this->name(); } }\n';
    const phpTree = phpParser.parse(php);
    const phpRoot = phpTree.rootNode as unknown as SynNode;
    const phpHit = resolveDefinition(
      phpRoot,
      at(php, '$this->name()') + '$this->'.length,
      'A.php',
      collectSymbols(phpRoot, 'A.php'),
      () => [],
      () => false,
    );
    expect(phpHit?.kind).toBe('method');
    expect(phpHit?.startLine).toBe(2);

    const pyParser = await language('python', 'tree-sitter-python.wasm');
    const py = '# функция\ndef hello(name):\n    return name\nhello("a")\n';
    const pyTree = pyParser.parse(py);
    const pyRoot = pyTree.rootNode as unknown as SynNode;
    const pyHit = resolveDefinition(
      pyRoot,
      at(py, 'hello("a")'),
      'a.py',
      collectSymbols(pyRoot, 'a.py'),
      () => [],
      () => false,
    );
    expect(pyHit?.kind).toBe('function');
    expect(pyHit?.startLine).toBe(2);
    expect(py.slice(pyHit!.nameStart, pyHit!.nameEnd)).toBe('hello');
    phpTree.delete();
    pyTree.delete();
  });

  it('finds a go function from another file when it is unique', async () => {
    const parser = await language('go', 'tree-sitter-go.wasm');
    const use = 'package p\nfunc main() { Hello() }\n';
    const def = 'package p\nfunc Hello() {}\n';
    const useTree = parser.parse(use);
    const defTree = parser.parse(def);
    const useRoot = useTree.rootNode as unknown as SynNode;
    const defRoot = defTree.rootNode as unknown as SynNode;
    const remote = collectSymbols(defRoot, 'hello.go');
    const hit = resolveDefinition(
      useRoot,
      at(use, 'Hello()'),
      'main.go',
      collectSymbols(useRoot, 'main.go'),
      (name) => remote.filter((symbol) => symbol.name === name),
      (file) => file === 'hello.go',
    );
    expect(hit?.path).toBe('hello.go');
    expect(hit?.kind).toBe('function');
    expect(hit?.startLine).toBe(2);
    useTree.delete();
    defTree.delete();
  });

  it('jumps to a php local assigned above a subscript write', async () => {
    const parser = await language('php', 'tree-sitter-php.wasm');
    const source = [
      '<?php',
      'function testAddBundlesAsString(): void',
      '{',
      '    $identifiers = [];',
      '    foreach ($this->bundles as $bundle) {',
      '        $className = get_class($bundle);',
      '        $identifiers[] = $className;',
      '    }',
      '    $this->collection->addBundles($identifiers);',
      '}',
    ].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'T.php');
    const declaredLine = source.slice(0, source.indexOf('$identifiers = []')).split('\n').length;
    const subscript = resolveDefinition(
      root,
      at(source, '$identifiers[]') + 1,
      'T.php',
      symbols,
      () => [],
      () => false,
    );
    const argument = resolveDefinition(
      root,
      at(source, 'addBundles($identifiers)') + 'addBundles('.length + 1,
      'T.php',
      symbols,
      () => [],
      () => false,
    );
    const bundle = resolveDefinition(
      root,
      at(source, 'get_class($bundle)') + 'get_class('.length + 1,
      'T.php',
      symbols,
      () => [],
      () => false,
    );
    expect(subscript?.kind).toBe('variable');
    expect(subscript?.startLine).toBe(declaredLine);
    expect(argument?.startLine).toBe(declaredLine);
    expect(bundle?.kind).toBe('variable');
    expect(source.slice(bundle!.nameStart, bundle!.nameEnd)).toBe('bundle');
    expect(bundle?.startLine).toBe(source.slice(0, source.indexOf('as $bundle')).split('\n').length);
    tree.delete();
  });

  it('jumps to a go short declaration and a ruby assignment', async () => {
    const goParser = await language('go', 'tree-sitter-go.wasm');
    const go = ['package p', 'func t() {', '  identifiers := []string{}', '  identifiers = append(identifiers, "a")', '  _ = identifiers', '}'].join('\n');
    const goTree = goParser.parse(go);
    const goRoot = goTree.rootNode as unknown as SynNode;
    const goHit = resolveDefinition(
      goRoot,
      at(go, '_ = identifiers') + '_ = '.length,
      'a.go',
      collectSymbols(goRoot, 'a.go'),
      () => [],
      () => false,
    );
    expect(goHit?.kind).toBe('variable');
    expect(goHit?.startLine).toBe(3);

    const rubyParser = await language('ruby', 'tree-sitter-ruby.wasm');
    const ruby = ['def t', '  identifiers = []', '  identifiers << 1', 'end'].join('\n');
    const rubyTree = rubyParser.parse(ruby);
    const rubyRoot = rubyTree.rootNode as unknown as SynNode;
    const rubyHit = resolveDefinition(
      rubyRoot,
      at(ruby, 'identifiers <<'),
      'a.rb',
      collectSymbols(rubyRoot, 'a.rb'),
      () => [],
      () => false,
    );
    expect(rubyHit?.kind).toBe('variable');
    expect(rubyHit?.startLine).toBe(2);
    goTree.delete();
    rubyTree.delete();
  });

  it('completes a php local inside a call and keeps the typed $', async () => {
    const parser = await language('php', 'tree-sitter-php.wasm');
    const source = ['<?php', 'function clean($cutoff) {', '    $dirTimes = [];', '    isset($di);', '}'].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'a.php');
    const dollar = at(source, '$di');
    const span = completionSpan(dollar, '$di');
    expect(span.from).toBe(dollar + 1);
    expect(span.prefix).toBe('di');
    const items = completionsFor(span.from, span.prefix, symbols, [], 'php');
    expect(items.some((item) => item.label === 'dirTimes' && item.boost === 30)).toBe(true);
    tree.delete();
  });

  it('completes a php arrow-function argument inside the call', async () => {
    const parser = await language('php', 'tree-sitter-php.wasm');
    const source = [
      '<?php',
      'class Testing {',
      '    public function testin() {',
      '        $test = array_map([1,2,3], fn (string $test = $other) => trim($test))',
      '    }',
      '}',
    ].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'a.php');
    const cursor = at(source, 'trim($test)') + 'trim('.length;
    const span = completionSpan(cursor, '$test');
    const items = completionsFor(span.from + span.prefix.length, span.prefix, symbols, [], 'php');
    const variable = items.find((item) => item.label === 'test');
    expect(variable?.boost).toBe(25);
    expect(symbols.some((symbol) => symbol.name === 'other')).toBe(false);
    tree.delete();
  });

  it('completes promoted properties on $this and resolves chained member types', async () => {
    const parser = await language('php', 'tree-sitter-php.wasm');
    const source = [
      '<?php',
      'class FrontendPathResolver {',
      '    public function __construct(',
      '        private readonly StorageOperationQueueRepositoryInterface $repository,',
      '        private readonly bool $enabled,',
      '    ) {',
      '        $this->repository->',
      '    }',
      '}',
    ].join('\n');
    const tree = parser.parse(source);
    const root = tree.rootNode as unknown as SynNode;
    const symbols = collectSymbols(root, 'Resolver.php');

    const prop = symbols.find((s) => s.name === 'repository' && s.kind === 'property');
    expect(prop).toBeDefined();
    expect(prop?.container).toBe('FrontendPathResolver');
    expect(prop?.typeAnnotation).toBe('StorageOperationQueueRepositoryInterface');

    const targetPos = at(source, '$this->repository->') + '$this->repository->'.length;
    const docSlice = source.slice(Math.max(0, targetPos - 120), targetPos);
    const span = completionSpan(targetPos, '', docSlice, targetPos);
    expect(span.member).toEqual({
      op: '->',
      receiver: '$this->repository',
    });

    const extras: SymbolInfo[] = [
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

    const items = completionsFor(targetPos, span.prefix, symbols, extras, 'php', span.member, root);
    const labels = items.map((i) => i.label);
    expect(labels).toContain('enqueue');
    expect(labels).not.toContain('enabled'); // not a method of repository
    expect(labels).not.toContain('__construct'); // constructor of FrontendPathResolver shouldn't appear
    expect(labels).not.toContain('array_chunk'); // stdlib functions shouldn't appear
    tree.delete();
  });
});
