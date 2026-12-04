import { describe, expect, it } from 'vitest';
import { envFilesNearerFirst, firstEnvKeyHit, locateEnvKey, type EnvKeyLocation } from './env';

function sliceKey(text: string, loc: EnvKeyLocation): string {
  const line = text.split('\n')[loc.line - 1] ?? '';
  return line.slice(loc.column, loc.endColumn);
}

describe('env key location', () => {
  const text = `{
  "dev": {
    "user": { "baseUrl": "nested" },
    "baseUrl": "http://localhost:3000"
  },
  "prod": {
    "baseUrl": "https://api.example.com"
  }
}
`;

  it('selects the direct key of the named environment', () => {
    const dev = locateEnvKey(text, 'dev', 'baseUrl');
    const prod = locateEnvKey(text, 'prod', 'baseUrl');
    expect(dev && sliceKey(text, dev)).toBe('"baseUrl"');
    expect(prod && sliceKey(text, prod)).toBe('"baseUrl"');
    expect(dev?.line).not.toBe(prod?.line);
    expect(locateEnvKey(text, 'dev', 'missing')).toBeNull();
  });

  it('ignores the same name nested inside a value', () => {
    const onlyNested = `{
  "dev": { "user": { "email": "nested" } }
}
`;
    expect(locateEnvKey(onlyNested, 'dev', 'email')).toBeNull();
  });

  it('prefers a nearer private file, then public, then a parent', () => {
    const nearerPrivate = '{ "dev": { "baseUrl": "http://priv" } }\n';
    const nearerPublic = '{ "dev": { "baseUrl": "http://pub", "email": "a@b.c" } }\n';
    const root = '{ "dev": { "baseUrl": "http://root", "token": "t" } }\n';
    const files = [
      { path: 'api/http-client.private.env.json', text: nearerPrivate },
      { path: 'api/http-client.env.json', text: nearerPublic },
      { path: 'http-client.env.json', text: root },
    ];
    expect(firstEnvKeyHit(files, 'dev', 'baseUrl')?.path).toBe('api/http-client.private.env.json');
    expect(firstEnvKeyHit(files, 'dev', 'email')?.path).toBe('api/http-client.env.json');
    expect(firstEnvKeyHit(files, 'dev', 'token')?.path).toBe('http-client.env.json');
    expect(sliceKey(nearerPublic, firstEnvKeyHit(files, 'dev', 'email')!)).toBe('"email"');
  });

  it('lists private then public from the file directory up to the root', () => {
    expect(envFilesNearerFirst('api/v1/demo.http')).toEqual([
      'api/v1/http-client.private.env.json',
      'api/v1/http-client.env.json',
      'api/http-client.private.env.json',
      'api/http-client.env.json',
      'http-client.private.env.json',
      'http-client.env.json',
    ]);
  });
});
