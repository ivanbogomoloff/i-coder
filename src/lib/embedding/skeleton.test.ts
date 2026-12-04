import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import Parser from 'web-tree-sitter';
import { hashText, skeletonChunks } from './skeleton';

const require = createRequire(import.meta.url);
const wasmRoot = path.join(path.dirname(require.resolve('tree-sitter-wasms/package.json')), 'out');

beforeAll(async () => {
  await Parser.init();
});

async function parse(file: string, source: string) {
  const lang = await Parser.Language.load(path.join(wasmRoot, file));
  const parser = new Parser();
  parser.setLanguage(lang);
  const tree = parser.parse(source);
  if (!tree) throw new Error('parse failed');
  return tree.rootNode;
}

describe('skeletonChunks', () => {
  it('keeps typescript signatures without bodies', async () => {
    const source = `
type JwtPayload = { sub: string; exp: number }
class JwtService {
  constructor(secret: string) { this.secret = secret }
  sign(payload: JwtPayload, ttlSec: number): string { return payload.sub }
  verify(token: string): JwtPayload { return { sub: '', exp: 0 } }
}
function parseHeader(token: string): { alg: string } { return { alg: 'x' } }
`;
    const root = await parse('tree-sitter-typescript.wasm', source);
    const chunks = skeletonChunks('src/auth/jwt.ts', source, root);
    expect(chunks.length).toBeGreaterThan(0);
    const text = chunks.map((c) => c.text).join('\n');
    expect(text).toContain('src/auth/jwt.ts');
    expect(text).toContain('class JwtService');
    expect(text).toContain('sign(payload: JwtPayload, ttlSec: number): string');
    expect(text).toContain('function parseHeader(token: string): { alg: string }');
    expect(text).not.toContain('return payload');
    expect(chunks[0].hash).toBe(hashText(chunks[0].text));
  });

  it('keeps python function and class definitions', async () => {
    const source = `
class User:
    def name(self) -> str:
        return "n"

def load_user(uid: int) -> User:
    return User()
`;
    const root = await parse('tree-sitter-python.wasm', source);
    const text = skeletonChunks('app/user.py', source, root).map((c) => c.text).join('\n');
    expect(text).toContain('class User');
    expect(text).toContain('def name(self) -> str');
    expect(text).toContain('def load_user(uid: int) -> User');
    expect(text).not.toContain('return');
  });

  it('indexes procedural php without functions via fallback chunk', async () => {
    const source = '<?php\necho "hi";\n';
    const root = await parse('tree-sitter-php.wasm', source);
    const chunks = skeletonChunks('index.php', source, root);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0].text).toContain('index.php');
    expect(chunks[0].text).toContain('echo "hi"');
    expect(chunks[0].id).toBe('index.php#0');
    expect(chunks[0].hash).toBe(hashText(chunks[0].text));
    expect(chunks[0].text.split('\n')[0]).toBe('index.php L1-2');
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[0].endLine).toBe(2);
  });

  it('prefixes each signature with its source line and sets the chunk header range', async () => {
    const source = `
type JwtPayload = { sub: string; exp: number }
class JwtService {
  constructor(secret: string) { this.secret = secret }
  sign(payload: JwtPayload, ttlSec: number): string { return payload.sub }
  verify(token: string): JwtPayload { return { sub: '', exp: 0 } }
}
function parseHeader(token: string): { alg: string } { return { alg: 'x' } }
`;
    const root = await parse('tree-sitter-typescript.wasm', source);
    const chunks = skeletonChunks('src/auth/jwt.ts', source, root);
    const text = chunks[0].text;
    expect(text.split('\n')[0]).toBe('src/auth/jwt.ts L2-8');
    expect(text).toContain('L3 class JwtService');
    expect(text).toContain('L4   constructor(secret: string)');
    expect(text).toContain('L5   sign(payload: JwtPayload, ttlSec: number): string');
    expect(text).toContain('L8 function parseHeader(token: string): { alg: string }');
    expect(chunks[0].startLine).toBe(2);
    expect(chunks[0].endLine).toBe(8);
  });

  it('numbers signatures with their real lines across packed chunks', async () => {
    const count = 400;
    const source = Array.from(
      { length: count },
      (_, i) => `function f${i}(a: number): number { return a + ${i} }`,
    ).join('\n');
    const root = await parse('tree-sitter-typescript.wasm', source);
    const chunks = skeletonChunks('big.ts', source, root);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.split('\n')[0]).toBe(`big.ts L${chunk.startLine}-${chunk.endLine}`);
      expect(chunk.text.length).toBeLessThanOrEqual(6000);
    }
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[chunks.length - 1].endLine).toBe(count);
    const rows = chunks.flatMap((chunk) => chunk.text.split('\n'));
    for (let i = 0; i < count; i++) {
      expect(rows).toContain(`L${i + 1} function f${i}(a: number): number`);
    }
  });
});
