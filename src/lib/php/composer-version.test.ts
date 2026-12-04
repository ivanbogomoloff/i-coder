import { describe, expect, it } from 'vitest';
import { phpVersionFromComposer } from './composer-version';

function composer(requirePhp: string, platform?: string): string {
  return JSON.stringify({
    require: { php: requirePhp },
    ...(platform ? { config: { platform: { php: platform } } } : {}),
  });
}

describe('phpVersionFromComposer', () => {
  it('prefers config.platform.php over require.php', () => {
    expect(phpVersionFromComposer(composer('^8.1', '8.2.14'))).toBe('8.2.14');
    expect(phpVersionFromComposer(composer('^8.2', '8.3'))).toBe('8.3.0');
  });

  it('uses the lower bound of require.php', () => {
    expect(phpVersionFromComposer(composer('^8.2'))).toBe('8.2.0');
    expect(phpVersionFromComposer(composer('>=8.1.3'))).toBe('8.1.3');
    expect(phpVersionFromComposer(composer('>=8.1 <8.3'))).toBe('8.1.0');
    expect(phpVersionFromComposer(composer('^8.1 || ^8.2'))).toBe('8.1.0');
  });

  it('falls through an unusable platform value', () => {
    expect(phpVersionFromComposer(composer('^8.2', 'latest'))).toBe('8.2.0');
  });

  it('returns null when the file has no version', () => {
    expect(phpVersionFromComposer(null)).toBeNull();
    expect(phpVersionFromComposer('{')).toBeNull();
    expect(phpVersionFromComposer('{ "require": {} }')).toBeNull();
    expect(phpVersionFromComposer(composer('<8.3'))).toBeNull();
  });
});
