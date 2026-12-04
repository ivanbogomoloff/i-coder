import { describe, expect, it } from 'vitest';
import { createGitIgnoreMatcher, loadGitIgnoreFromFs, parseGitignore } from './gitignore';
import {
  CONTEXT_CHAR_LIMIT,
  containsPersonalData,
  isEnvFilePath,
  maskEnvFileContent,
  prepareContextFile,
  redactPersonalData,
  shouldIgnorePath,
} from './context-filter';

describe('parseGitignore', () => {
  it('ignores node_modules via pattern', () => {
    const m = createGitIgnoreMatcher(parseGitignore('node_modules/\n*.log\n'));
    expect(m.ignores('node_modules', true)).toBe(true);
    expect(m.ignores('node_modules/pkg/index.js')).toBe(true);
    expect(m.ignores('debug.log')).toBe(true);
    expect(m.ignores('src/main.ts')).toBe(false);
  });

  it('supports negation', () => {
    const m = createGitIgnoreMatcher(parseGitignore('*.log\n!important.log\n'));
    expect(m.ignores('foo.log')).toBe(true);
    expect(m.ignores('important.log')).toBe(false);
  });

  it('skips negation when allowNegation is false', () => {
    const m = createGitIgnoreMatcher(
      parseGitignore('*.log\n!keep.log\n', { allowNegation: false }),
    );
    expect(m.ignores('keep.log')).toBe(true);
    expect(m.ignores('other.log')).toBe(true);
  });
});

function fakeFs(files: Record<string, string>) {
  return {
    readFile: async (path: string) => {
      if (!(path in files)) throw new Error(`missing ${path}`);
      return files[path];
    },
  };
}

describe('loadGitIgnoreFromFs', () => {
  it('lets .icoderignore override earlier rules', async () => {
    const m = await loadGitIgnoreFromFs(
      fakeFs({
        '.gitignore': '*.log\n',
        '.icoderignore': '!keep.log\n',
      }),
    );
    expect(m.fromFile).toBe(true);
    expect(m.ignores('other.log')).toBe(true);
    expect(m.ignores('keep.log')).toBe(false);
  });

  it('does not un-ignore via .aiexclude negation', async () => {
    const m = await loadGitIgnoreFromFs(
      fakeFs({
        '.gitignore': '*.log\n',
        '.aiexclude': '!keep.log\n',
      }),
    );
    expect(m.ignores('keep.log')).toBe(true);
  });

  it('sets fromFile when only .icoderignore exists', async () => {
    const m = await loadGitIgnoreFromFs(fakeFs({ '.icoderignore': 'secret.txt\n' }));
    expect(m.fromFile).toBe(true);
    expect(m.ignores('secret.txt')).toBe(true);
    expect(m.ignores('src/main.ts')).toBe(false);
  });
});

describe('prepareContextFile', () => {
  it('ignores binary extensions', () => {
    const r = prepareContextFile('assets/logo.png', 'xxxxx');
    expect(r.status).toBe('ignored');
    expect(r.content).toBeUndefined();
  });

  it('sends .http and .rest files as text', () => {
    expect(prepareContextFile('api.http', 'GET {{host}}/health\n').status).toBe('ok');
    expect(prepareContextFile('api.rest', 'GET /health\n').content).toContain('GET /health');
  });

  it('samples csv', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `a,b,${i}`);
    const r = prepareContextFile('data.csv', lines.join('\n'), { ru: true });
    expect(r.status).toBe('sample');
    expect(r.content).toContain('Показаны первые 5');
    expect(r.content!.split('\n').length).toBeGreaterThan(5);
  });

  it('truncates large text', () => {
    const big = 'x'.repeat(CONTEXT_CHAR_LIMIT + 500);
    const r = prepareContextFile('big.ts', big, { ru: false });
    expect(r.status).toBe('truncated');
    expect(r.content!.length).toBeLessThan(big.length);
    expect(r.content).toContain('Truncated');
  });

  it('ignores generated min.js', () => {
    const r = prepareContextFile('vendor/app.min.js', 'console.log(1)');
    expect(r.status).toBe('ignored');
  });

  it('leaves personal data in file content while masking is disabled', () => {
    const r = prepareContextFile(
      'notes.txt',
      'contact me at user@yandex.ru or +7 (999) 123-45-67',
      { ru: true },
    );
    expect(r.status).toBe('ok');
    expect(r.content).toContain('user@yandex.ru');
    expect(r.content).toContain('+7 (999) 123-45-67');
    expect(r.note).toBeUndefined();
  });

  it('keeps fixture emails in file content', () => {
    const r = prepareContextFile('notes.txt', 'docs use user@example.com', { ru: true });
    expect(r.status).toBe('ok');
    expect(r.content).toContain('user@example.com');
    expect(r.content).not.toContain('[EMAIL_HIDDEN]');
  });
});

describe('personal data filter', () => {
  it('detects email and phone', () => {
    expect(containsPersonalData('hello user@test.ru')).toBe(true);
    expect(containsPersonalData('call 89991234567')).toBe(true);
    expect(containsPersonalData('const x = 1')).toBe(false);
    expect(containsPersonalData('hello user@example.com')).toBe(false);
  });

  it('redacts passport-like and card patterns', () => {
    const { text, redacted, kinds } = redactPersonalData(
      'passport 4510 123456 card 4111 1111 1111 1111',
    );
    expect(redacted).toBe(true);
    expect(kinds).toContain('passport');
    expect(kinds).toContain('card');
    expect(text).toContain('[PASSPORT_HIDDEN]');
    expect(text).toContain('[CARD_HIDDEN]');
  });
});

describe('env masking', () => {
  it('masks .env values and keeps keys', () => {
    expect(isEnvFilePath('.env')).toBe(true);
    expect(isEnvFilePath('config/.env.local')).toBe(true);
    expect(isEnvFilePath('.env.example')).toBe(false);
    expect(isEnvFilePath('.env.example.local')).toBe(false);
    expect(isEnvFilePath('src/app.ts')).toBe(false);

    const { text, masked } = maskEnvFileContent(
      '# comment\n\nFOO=secret\nBAR="x y"\nexport BAZ=ab\nEMPTY=\n',
    );
    expect(masked).toBe(true);
    expect(text).toContain('# comment');
    expect(text).toContain('FOO=******');
    expect(text).toContain('BAR=***');
    expect(text).toContain('export BAZ=**');
    expect(text).toContain('EMPTY=');
    expect(text).not.toContain('secret');
  });

  it('prepareContextFile leaves .env values while masking is disabled', () => {
    const masked = prepareContextFile('.env.local', 'ENV_VAR=secret\nENV_VAR_2=password1\n', {
      ru: true,
    });
    expect(masked.status).toBe('ok');
    expect(masked.content).toContain('ENV_VAR=secret');
    expect(masked.content).toContain('ENV_VAR_2=password1');
    expect(masked.note).toBeUndefined();

    const example = prepareContextFile('.env.example', 'FOO=changeme\n');
    expect(example.content).toContain('FOO=changeme');
    expect(example.note).toBeUndefined();
  });

  it('does not apply env masking to source files', () => {
    const r = prepareContextFile('src/app.ts', 'const x = process.env.FOO;\n');
    expect(r.content).toContain('process.env.FOO');
  });
});

describe('shouldIgnorePath', () => {
  it('skips dist and node_modules', () => {
    expect(shouldIgnorePath('dist', true)).toBe(true);
    expect(shouldIgnorePath('node_modules/x', false)).toBe(true);
    expect(shouldIgnorePath('src/App.svelte', false)).toBe(false);
  });
});
