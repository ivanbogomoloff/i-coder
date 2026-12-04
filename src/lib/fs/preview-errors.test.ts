import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PREVIEW_ERROR_MESSAGE_LIMIT,
  PREVIEW_ERROR_SOURCE,
  previewErrorEventFromMessage,
  previewErrorLabel,
} from './preview-errors';

const page = 'https://i-coder.test/preview/fs/s/sess/games/index.html';

function message(partial: Record<string, unknown> = {}) {
  return {
    source: PREVIEW_ERROR_SOURCE,
    kind: 'error',
    message: 'boom',
    filename: page,
    lineno: 2,
    colno: 4,
    page,
    ...partial,
  };
}

describe('previewErrorEventFromMessage', () => {
  it('shifts html lines by the injected bridge line', () => {
    expect(previewErrorEventFromMessage(message())).toEqual({
      type: 'error',
      error: {
        kind: 'error',
        message: 'boom',
        path: 'games/index.html',
        lineno: 1,
        colno: 4,
      },
    });
    expect(previewErrorEventFromMessage(message({ page: `${page}?r=1` }))).toMatchObject({
      type: 'error',
      error: { lineno: 1, path: 'games/index.html' },
    });
  });

  it('drops a hit on the injected line itself', () => {
    const event = previewErrorEventFromMessage(message({ lineno: 1, colno: 1 }));
    expect(event).toMatchObject({ type: 'error', error: { lineno: 0 } });
  });

  it('keeps external script lines', () => {
    const filename = 'https://i-coder.test/preview/fs/s/sess/games/app.js';
    expect(
      previewErrorEventFromMessage(message({ filename, lineno: 12, colno: 2, message: 'nope' })),
    ).toEqual({
      type: 'error',
      error: { kind: 'error', message: 'nope', path: 'games/app.js', lineno: 12, colno: 2 },
    });
  });

  it('truncates long messages and fills an empty one', () => {
    const long = previewErrorEventFromMessage(message({ message: 'x'.repeat(800), lineno: 3 }));
    expect(long?.type === 'error' && long.error.message.length).toBe(PREVIEW_ERROR_MESSAGE_LIMIT);
    expect(previewErrorEventFromMessage(message({ message: '   ', lineno: 3 }))).toMatchObject({
      type: 'error',
      error: { message: 'Ошибка' },
    });
  });

  it('rewrites a failed resource to the project path', () => {
    const filename = 'https://i-coder.test/preview/fs/s/sess/js/missing.js';
    expect(
      previewErrorEventFromMessage({
        source: PREVIEW_ERROR_SOURCE,
        kind: 'resource',
        message: `Не удалось загрузить ${filename}`,
        filename,
        lineno: 0,
        colno: 0,
        page,
      }),
    ).toEqual({
      type: 'error',
      error: {
        kind: 'resource',
        message: 'Не удалось загрузить js/missing.js',
        path: 'js/missing.js',
        lineno: 0,
        colno: 0,
      },
    });
  });

  it('ignores foreign payloads and accepts reset', () => {
    expect(previewErrorEventFromMessage(null)).toBeNull();
    expect(previewErrorEventFromMessage({ source: 'other', kind: 'error' })).toBeNull();
    expect(previewErrorEventFromMessage({ source: PREVIEW_ERROR_SOURCE, kind: 'reset' })).toEqual({
      type: 'reset',
    });
  });
});

describe('previewErrorLabel', () => {
  it('formats path, line and column', () => {
    expect(
      previewErrorLabel({ kind: 'error', message: 'a', path: 'app.js', lineno: 3, colno: 1 }),
    ).toBe('app.js:3:1');
    expect(
      previewErrorLabel({ kind: 'error', message: 'a', path: 'app.js', lineno: 3, colno: 0 }),
    ).toBe('app.js:3');
    expect(
      previewErrorLabel({ kind: 'resource', message: 'a', path: 'app.js', lineno: 0, colno: 0 }),
    ).toBe('app.js');
    expect(previewErrorLabel({ kind: 'error', message: 'a', path: '', lineno: 1, colno: 1 })).toBe(
      '',
    );
  });
});

describe('preview bridge script', () => {
  it('is a single html line that parses', () => {
    const swPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../public/preview/sw.js');
    const sw = readFileSync(swPath, 'utf8');
    const marker = "const PREVIEW_BRIDGE_LINE = '";
    const start = sw.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    const end = sw.indexOf("';\n", start);
    const literal = sw.slice(start + marker.length, end);
    expect(literal.includes('\n')).toBe(false);
    const decoded = literal.replace(/\\n/g, '\n');
    expect(decoded.endsWith('\n')).toBe(true);
    expect(decoded.slice(0, -1).includes('\n')).toBe(false);
    const code = decoded.slice('<script>'.length, decoded.lastIndexOf('</script>'));
    expect(code.length).toBeGreaterThan(0);
    expect(() => new Function(code)).not.toThrow();
  });
});
