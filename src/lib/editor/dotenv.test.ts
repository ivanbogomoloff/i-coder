import { LanguageSupport } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import { tokenizeDotenv, type DotenvToken } from './dotenv';
import { extForFence, langFor } from './languages';

function token(tokens: DotenvToken[], text: string): DotenvToken | undefined {
  return tokens.find((item) => item.text === text);
}

function languageName(path: string): string | null {
  const ext = langFor(path);
  return ext instanceof LanguageSupport ? ext.language.name : null;
}

describe('dotenv highlighter', () => {
  const doc = [
    '# comment',
    'export KEY="hello ${NAME} $OTHER"',
    'FOO=bar # note',
    "BAZ='literal ${KEEP}'",
    'ESCAPED="pre \\$NAME post"',
    'MSG="hello',
    'world"',
    '',
    'PORT=3000',
  ].join('\n');
  const tokens = tokenizeDotenv(doc);

  it('highlights comments, export, keys, values and interpolation', () => {
    expect(token(tokens, '# comment')?.style).toBe('comment');
    expect(token(tokens, 'export')?.style).toBe('keyword');
    expect(token(tokens, 'KEY')?.style).toBe('propertyName');
    expect(token(tokens, 'hello ')?.style).toBe('string');
    expect(token(tokens, '${NAME}')?.style).toBe('variableName.special');
    expect(token(tokens, '$OTHER')?.style).toBe('variableName.special');
    expect(token(tokens, 'FOO')?.style).toBe('propertyName');
    expect(token(tokens, 'bar')?.style).toBe('string');
    expect(token(tokens, '# note')?.style).toBe('comment');
    expect(token(tokens, 'BAZ')?.style).toBe('propertyName');
    expect(token(tokens, "literal ${KEEP}'")?.style).toBe('string');
    expect(token(tokens, 'PORT')?.style).toBe('propertyName');
    expect(token(tokens, '3000')?.style).toBe('string');
  });

  it('keeps escaped dollars inside double quotes as a string', () => {
    expect(tokens.some((item) => item.text.includes('$NAME') && item.style === 'variableName.special')).toBe(
      false,
    );
    expect(tokens.some((item) => item.text.includes('\\$NAME') && item.style === 'string')).toBe(true);
  });

  it('keeps a multiline double-quoted value as a string', () => {
    expect(token(tokens, 'hello')?.style).toBe('string');
    expect(token(tokens, 'world"')?.style).toBe('string');
  });
});

describe('langFor dotenv paths', () => {
  it('uses dotenv for .env, .env.* and *.env', () => {
    expect(languageName('.env')).toBe('dotenv');
    expect(languageName('config/.env.local')).toBe('dotenv');
    expect(languageName('config/.env.example')).toBe('dotenv');
    expect(languageName('config/.env.production')).toBe('dotenv');
    expect(languageName('deploy/config.env')).toBe('dotenv');
  });

  it('leaves .envrc and json env files alone', () => {
    expect(languageName('.envrc')).toBeNull();
    expect(languageName('api/http-client.env.json')).toBe('json');
  });

  it('maps env and dotenv fences to .env', () => {
    expect(extForFence('env')).toBe('.env');
    expect(extForFence('dotenv')).toBe('.env');
    expect(languageName('.env')).toBe('dotenv');
  });
});
