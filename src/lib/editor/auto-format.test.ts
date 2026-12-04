import { describe, expect, it } from 'vitest';
import { prepareInitialContent } from './auto-format';

describe('prepareInitialContent', () => {
  it('pretty-prints JSON into data.json', () => {
    const prepared = prepareInitialContent('{"a":1,"b":2}');
    expect(prepared.filename).toBe('data.json');
    expect(prepared.content).toBe('{\n  "a": 1,\n  "b": 2\n}\n');
  });

  it('detects JavaScript and indents a compact function', () => {
    const prepared = prepareInitialContent('function test(){return 1;}');
    expect(prepared.filename).toBe('main.js');
    expect(prepared.content).toMatch(/^function test\(\)\{\n\s+return 1;\n\}\n?$/);
  });

  it('detects TypeScript', () => {
    const prepared = prepareInitialContent('const name: string = "ada";');
    expect(prepared.filename).toBe('main.ts');
    expect(prepared.content).toContain('const name: string = "ada"');
  });

  it('detects Python without rewriting significant indentation', () => {
    const prepared = prepareInitialContent('def greet():\n    print("hi")\n');
    expect(prepared.filename).toBe('main.py');
    expect(prepared.content).toBe('def greet():\n    print("hi")\n');
  });

  it('detects Go', () => {
    const prepared = prepareInitialContent('package main\nfunc main(){println(1)}');
    expect(prepared.filename).toBe('main.go');
    expect(prepared.content).toMatch(/func main\(\)\{\n\s+println\(1\)/);
  });

  it('detects HTML and splits compact tags', () => {
    const prepared = prepareInitialContent('<div><p>hi</p></div>');
    expect(prepared.filename).toBe('index.html');
    expect(prepared.content).toContain('<div>');
    expect(prepared.content).toContain('<p>hi</p>');
  });

  it('keeps unrecognized text as main.txt', () => {
    const prepared = prepareInitialContent('just a note');
    expect(prepared.filename).toBe('main.txt');
    expect(prepared.content).toBe('just a note\n');
  });
});
