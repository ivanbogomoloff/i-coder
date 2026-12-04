import { describe, expect, it } from 'vitest';
import {
  detectPhpProject,
  frameworkNoticeText,
  type PhpDetect,
} from './detect';

const off = { symfony: false, laravel: false };

function detect(text: string | null, present: string[], hasComposer = text != null): PhpDetect {
  return detectPhpProject({ hasComposer, composerText: text, present: new Set(present) });
}

describe('detectPhpProject', () => {
  it('treats a root composer.json as a PHP project without naming a framework', () => {
    expect(detect(null, [], false)).toEqual({
      composer: false,
      symfony: false,
      laravel: false,
    });
    expect(detect('{ "require": { "php": "^8.2" } }', [])).toEqual({
      composer: true,
      symfony: false,
      laravel: false,
    });
  });

  it('recognizes Symfony only with the framework package and a marker file', () => {
    const json = '{ "require": { "symfony/framework-bundle": "^7.0" } }';
    expect(detect(json, []).symfony).toBe(false);
    expect(detect(json, ['bin/console']).symfony).toBe(true);
    expect(detect(json, ['config/services.yaml']).symfony).toBe(true);
    expect(detect('{ "require": { "symfony/flex": "^2" } }', ['symfony.lock']).symfony).toBe(true);
    expect(detect('{ "require": { "symfony/console": "^7" } }', ['bin/console']).symfony).toBe(false);
  });

  it('recognizes Laravel only with laravel/framework and artisan or bootstrap/app.php', () => {
    const json = '{ "require": { "laravel/framework": "^11.0" } }';
    expect(detect(json, []).laravel).toBe(false);
    expect(detect(json, ['artisan']).laravel).toBe(true);
    expect(detect(json, ['bootstrap/app.php']).laravel).toBe(true);
    expect(detect('{ "require": { "laravel/tinker": "^2" } }', ['artisan']).laravel).toBe(false);
  });
});

describe('frameworkNoticeText', () => {
  const both: PhpDetect = { composer: true, symfony: true, laravel: true };

  it('names the framework that is still switched off', () => {
    expect(frameworkNoticeText({ composer: true, symfony: true, laravel: false }, off)).toBe(
      'Ваш проект похож на Symfony',
    );
    expect(frameworkNoticeText({ composer: true, symfony: false, laravel: true }, off)).toBe(
      'Ваш проект похож на Laravel',
    );
    expect(frameworkNoticeText(both, off)).toBe('Ваш проект похож на Symfony и Laravel');
  });

  it('stays quiet when the matched integration is already on', () => {
    expect(frameworkNoticeText(both, { symfony: true, laravel: true })).toBeNull();
    expect(frameworkNoticeText(both, { symfony: true, laravel: false })).toBe(
      'Ваш проект похож на Laravel',
    );
    expect(frameworkNoticeText({ composer: true, symfony: false, laravel: false }, off)).toBeNull();
  });
});
