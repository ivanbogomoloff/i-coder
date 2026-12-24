import { describe, expect, it } from 'vitest';
import type { ModelSecurity } from '../types';
import { checkFetchUrlSecurity, checkRunCommandSecurity } from './model-security';

const ROOT = '/home/ivanb/www/laravel-demo';

function check(command: string, security: ModelSecurity | undefined, cwd = ROOT) {
  return checkRunCommandSecurity(command, ROOT, cwd, security);
}

describe('checkRunCommandSecurity', () => {
  it('skips every check when all flags are off', () => {
    expect(check('ls /tmp/app', undefined)).toBeNull();
    expect(check('ls /tmp/app', {})).toBeNull();
    expect(check('ssh host', { denyPrograms: false, denyProgramsList: 'ssh' })).toBeNull();
  });

  it('refuses a path outside the project only when confineToProject is on', () => {
    expect(check('ls /tmp/app', { confineToProject: true })).toContain('вне корня проекта');
    expect(check('ls /tmp/app', { confineToProject: false })).toBeNull();
  });

  it('matches a plain deny path and everything inside it', () => {
    const security: ModelSecurity = {
      denyPaths: true,
      denyPathGlobs: '/etc\n/home/secure/dir',
    };
    expect(check('cat /etc/hosts', security)).toContain('/etc');
    expect(check('ls /home/secure/dir', security)).toContain('/home/secure/dir');
    expect(check('ls /home/secure/dir/nested', security)).toContain('/home/secure/dir');
    expect(check('ls src', security)).toBeNull();
  });

  it('resolves a relative deny glob from the project root', () => {
    const security: ModelSecurity = { denyPaths: true, denyPathGlobs: 'secret/**' };
    expect(check('cat secret/key', security)).toContain('secret/**');
    expect(check('cat src/app.ts', security)).toBeNull();
  });

  it('does not apply path globs when the checkbox is off', () => {
    expect(check('cat /etc/hosts', { denyPaths: false, denyPathGlobs: '/etc' })).toBeNull();
  });

  it('refuses ssh and /bin/ssh when the program is listed', () => {
    const security: ModelSecurity = { denyPrograms: true, denyProgramsList: 'ssh' };
    expect(check('ssh host', security)).toContain('ssh');
    expect(check('/bin/ssh host', security)).toContain('ssh');
    expect(check('/usr/bin/ssh host', security)).toContain('ssh');
    expect(check('C:\\Windows\\System32\\ssh.exe host', security)).toContain('ssh');
    expect(check('ls', security)).toBeNull();
  });

  it('sees a denied program behind env and sh -c', () => {
    const security: ModelSecurity = { denyPrograms: true, denyProgramsList: 'ssh' };
    expect(check('env ssh host', security)).toContain('ssh');
    expect(check('bash -c "ssh host"', security)).toContain('ssh');
  });

  it('refuses a URL in the command when denyUrls is on', () => {
    const security: ModelSecurity = { denyUrls: true, denyUrlGlobs: 'https://evil.example' };
    expect(check('curl https://evil.example/x', security)).toContain('evil.example');
    expect(check('curl https://ok.example/x', security)).toBeNull();
  });
});

describe('checkFetchUrlSecurity', () => {
  it('blocks a listed URL and ignores the list when the flag is off', () => {
    expect(
      checkFetchUrlSecurity('https://evil.example/page', {
        denyUrls: true,
        denyUrlGlobs: 'https://evil.example',
      }),
    ).toContain('evil.example');
    expect(
      checkFetchUrlSecurity('https://evil.example/page', {
        denyUrls: false,
        denyUrlGlobs: 'https://evil.example',
      }),
    ).toBeNull();
    expect(checkFetchUrlSecurity('https://evil.example/page', undefined)).toBeNull();
  });
});
