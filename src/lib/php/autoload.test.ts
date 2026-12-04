import { describe, expect, it } from 'vitest';
import { mergeAutoload, parseAutoloadPsr4Php, parseComposerAutoload, resolveClassFiles } from './autoload';

const composer = `{
  "autoload": { "psr-4": { "App\\\\": "src/", "Empty\\\\": "" } },
  "autoload-dev": { "psr-4": { "App\\\\Tests\\\\": "tests/" } }
}`;

const psr4 = `<?php
$vendorDir = dirname(__DIR__);
$baseDir = dirname($vendorDir);
return array(
    'App\\\\' => array($baseDir . '/src'),
    'Symfony\\\\Component\\\\HttpKernel\\\\' => array($vendorDir . '/symfony/http-kernel'),
    'Foo\\\\' => array($vendorDir . '/foo/a', $vendorDir . '/foo/b'),
);
`;

describe('parseComposerAutoload', () => {
  it('reads psr-4 from autoload and autoload-dev', () => {
    expect(parseComposerAutoload(composer)).toEqual([
      { prefix: 'App\\', dirs: ['src'] },
      { prefix: 'Empty\\', dirs: [''] },
      { prefix: 'App\\Tests\\', dirs: ['tests'] },
    ]);
  });

  it('returns nothing for invalid json', () => {
    expect(parseComposerAutoload('{')).toEqual([]);
  });
});

describe('parseAutoloadPsr4Php', () => {
  it('maps baseDir and vendorDir paths', () => {
    expect(parseAutoloadPsr4Php(psr4)).toEqual([
      { prefix: 'App\\', dirs: ['src'] },
      { prefix: 'Symfony\\Component\\HttpKernel\\', dirs: ['vendor/symfony/http-kernel'] },
      { prefix: 'Foo\\', dirs: ['vendor/foo/a', 'vendor/foo/b'] },
    ]);
  });
});

describe('resolveClassFiles', () => {
  const map = mergeAutoload([parseComposerAutoload(composer), parseAutoloadPsr4Php(psr4)]);

  it('uses the longest prefix and keeps every directory of that prefix', () => {
    expect(resolveClassFiles('App\\Service\\Mailer', map)).toEqual(['src/Service/Mailer.php']);
    expect(resolveClassFiles('\\App\\Tests\\MailerTest', map)).toEqual(['tests/MailerTest.php']);
    expect(resolveClassFiles('Symfony\\Component\\HttpKernel\\Kernel', map)).toEqual([
      'vendor/symfony/http-kernel/Kernel.php',
    ]);
    expect(resolveClassFiles('Foo\\Bar', map)).toEqual(['vendor/foo/a/Bar.php', 'vendor/foo/b/Bar.php']);
  });

  it('returns nothing when no prefix matches', () => {
    expect(resolveClassFiles('Other\\Thing', map)).toEqual([]);
  });
});
