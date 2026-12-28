import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import Parser from 'web-tree-sitter';
import { buildControlFlow } from './cfg';
import { cfgToMermaid } from './cfg-mermaid';
import type { SynNode } from './symbols';

const require = createRequire(import.meta.url);
const wasmRoot = path.join(path.dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');

async function parse(language: string, file: string, source: string): Promise<SynNode> {
  const lang = await Parser.Language.load(path.join(wasmRoot, file));
  const parser = new Parser();
  parser.setLanguage(lang);
  return parser.parse(source).rootNode as unknown as SynNode;
}

beforeAll(async () => {
  await Parser.init();
});

describe('buildControlFlow', () => {
  it('builds a javascript function flowchart with a branch', async () => {
    const source = `function abs(n) {\n  if (n < 0) {\n    return -n;\n  }\n  return n;\n}\n`;
    const root = await parse('javascript', 'tree-sitter-javascript.wasm', source);
    const build = buildControlFlow(root);
    expect(build.graphs.length).toBe(1);
    expect(build.graphs[0]?.title).toContain('abs');
    expect(build.graphs[0]?.nodes.some((node) => node.kind === 'if')).toBe(true);
    expect(build.graphs[0]?.nodes.some((node) => node.kind === 'return')).toBe(true);
    const mermaid = cfgToMermaid(build);
    expect(mermaid.source).toContain('layout: elk');
    expect(mermaid.source).toContain('flowchart TD');
    expect(Object.keys(mermaid.lines).length).toBeGreaterThan(0);
  });

  it('builds a python function flowchart with a loop', async () => {
    const source = `def total(items):\n    n = 0\n    for item in items:\n        n += item\n    return n\n`;
    const root = await parse('python', 'tree-sitter-python.wasm', source);
    const build = buildControlFlow(root);
    expect(build.graphs[0]?.title).toContain('total');
    expect(build.graphs[0]?.nodes.some((node) => node.kind === 'loop')).toBe(true);
  });

  it('visualizes a selected fragment without requiring a full function', async () => {
    const source = `if (ok) {\n  run();\n}\n`;
    const root = await parse('javascript', 'tree-sitter-javascript.wasm', source);
    const build = buildControlFlow(root, { from: 0, to: source.length });
    expect(build.graphs.length).toBe(1);
    expect(build.graphs[0]?.nodes.some((node) => node.kind === 'if')).toBe(true);
  });
});
