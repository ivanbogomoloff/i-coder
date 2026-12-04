import { describe, expect, it } from 'vitest';
import { normalizeFrameworkPrefs } from '../php/prefs';
import { laravelInitializationOptions, splitCommand } from './laravel-options';

describe('splitCommand', () => {
  it('splits on whitespace and keeps quoted paths', () => {
    expect(splitCommand('docker compose exec -T app php')).toEqual([
      'docker',
      'compose',
      'exec',
      '-T',
      'app',
      'php',
    ]);
    expect(splitCommand('"/opt/My PHP/bin/php"')).toEqual(['/opt/My PHP/bin/php']);
    expect(splitCommand('   ')).toEqual([]);
  });
});

describe('laravelInitializationOptions', () => {
  it('uses auto detection for local PHP', () => {
    expect(laravelInitializationOptions({ laravelPhpMode: 'local', laravelPhpCommand: '' })).toEqual({
      ok: true,
      options: { phpEnvironment: 'auto', memoryLimit: '512M' },
    });
  });

  it('sends an explicit binary for local PHP', () => {
    expect(laravelInitializationOptions({ laravelPhpMode: 'local', laravelPhpCommand: '/usr/bin/php' })).toEqual({
      ok: true,
      options: { phpEnvironment: 'local', phpCommand: ['/usr/bin/php'], memoryLimit: '512M' },
    });
  });

  it('lets Sail pick the command', () => {
    expect(laravelInitializationOptions({ laravelPhpMode: 'sail', laravelPhpCommand: 'ignored' })).toEqual({
      ok: true,
      options: { phpEnvironment: 'sail', memoryLimit: '512M' },
    });
  });

  it('sends docker as a phpCommand array', () => {
    expect(
      laravelInitializationOptions({
        laravelPhpMode: 'docker',
        laravelPhpCommand: 'docker compose exec -T -w /var/www/html app php',
      }),
    ).toEqual({
      ok: true,
      options: {
        phpCommand: ['docker', 'compose', 'exec', '-T', '-w', '/var/www/html', 'app', 'php'],
        memoryLimit: '512M',
      },
    });
  });

  it('refuses an empty docker command', () => {
    expect(laravelInitializationOptions({ laravelPhpMode: 'docker', laravelPhpCommand: '  ' })).toEqual({
      ok: false,
      error: 'Enter the PHP command',
    });
  });
});

describe('normalizeFrameworkPrefs', () => {
  it('turns Laravel LSP on when the field was never stored', () => {
    expect(normalizeFrameworkPrefs({ laravel: true })).toMatchObject({
      laravel: true,
      laravelLsp: true,
      laravelPhpMode: 'local',
      laravelPhpCommand: '',
    });
    expect(normalizeFrameworkPrefs(null).laravelLsp).toBe(true);
  });

  it('keeps an explicit off switch and a known mode', () => {
    expect(
      normalizeFrameworkPrefs({ laravelLsp: false, laravelPhpMode: 'sail', laravelPhpCommand: ' php ' }),
    ).toMatchObject({
      laravelLsp: false,
      laravelPhpMode: 'sail',
      laravelPhpCommand: 'php',
    });
    expect(normalizeFrameworkPrefs({ laravelPhpMode: 'nope' }).laravelPhpMode).toBe('local');
  });
});
