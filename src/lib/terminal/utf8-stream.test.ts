import { describe, expect, it } from 'vitest';
import { createUtf8Stream } from './utf8-stream';

describe('createUtf8Stream', () => {
  it('joins a cyrillic character split after its first byte', () => {
    const bytes = new TextEncoder().encode('привет');
    const stream = createUtf8Stream();
    const first = stream.push(bytes.slice(0, 1));
    const rest = stream.push(bytes.slice(1));
    expect(first + rest).toBe('привет');
    expect(first + rest).not.toContain('\uFFFD');
  });
});
