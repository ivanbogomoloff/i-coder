import { describe, expect, it } from 'vitest';
import { checkCommandPaths, normalizeAbs, splitShellWords } from './path-guard';

const ROOT = '/Users/me/proj';

describe('checkCommandPaths (POSIX)', () => {
  it.each([
    ['ls'],
    ['ls -la src'],
    ['npm test 2>/dev/null'],
    ['git diff > out.txt'],
    ['/usr/bin/env node -v'],
    ['cat /Users/me/proj/src/a.ts'],
    ['nohup npm run dev > .icoder-dev.log 2>&1 &'],
    ['git commit -m "fix /api path"'],
    ['cd src && ls'],
  ])('allows %s', (command) => {
    expect(checkCommandPaths(command, ROOT, ROOT)).toBeNull();
  });

  it.each([
    ['cat /etc/hosts'],
    ['cat /Users/me/projX/a'],
    ['ls ../'],
    ['ls src/../..'],
    ['cat ~/.ssh/config'],
    ['echo $HOME'],
    ['echo ${HOME}/x'],
    ['cd ..'],
    ['cd'],
    ['cd -'],
    ['cat "/etc/hosts"'],
    ['bash -c "cat /etc/hosts"'],
    ['npm run build --outDir=/tmp/x'],
    ['ls -la > /tmp/log'],
    ['ls /root/x'],
  ])('refuses %s', (command) => {
    const message = checkCommandPaths(command, ROOT, ROOT);
    expect(message).toContain('вне корня проекта');
  });

  it('resolves relative paths from the current terminal cwd', () => {
    expect(checkCommandPaths('ls ../x', ROOT, `${ROOT}/src`)).toBeNull();
    expect(checkCommandPaths('ls ../../x', ROOT, `${ROOT}/src`)).not.toBeNull();
  });

  it('tracks cd across && and ; and still refuses a step outside the root', () => {
    expect(checkCommandPaths('cd backend && go mod tidy && cd ..', ROOT, ROOT)).toBeNull();
    expect(checkCommandPaths('cd src && ls ../x', ROOT, ROOT)).toBeNull();
    expect(checkCommandPaths('cd src; ls ..', ROOT, ROOT)).toBeNull();
    expect(checkCommandPaths('cd backend && cd .. && cd ..', ROOT, ROOT)).toContain('вне корня проекта');
    expect(checkCommandPaths('cd src | ls ..', ROOT, ROOT)).toContain('вне корня проекта');
    expect(checkCommandPaths('cd src || ls ..', ROOT, ROOT)).toContain('вне корня проекта');
    expect(checkCommandPaths('cd src && ls ../../x', ROOT, ROOT)).toContain('вне корня проекта');
  });

  it('refuses when the current cwd is already outside the root', () => {
    expect(checkCommandPaths('ls', ROOT, '/tmp')).toContain('Текущий каталог терминала');
  });

  it('names the offending path in the message', () => {
    expect(checkCommandPaths('ls /root/x', ROOT, ROOT)).toContain('«/root/x»');
  });
});

describe('checkCommandPaths (Windows)', () => {
  const WIN_ROOT = 'C:\\Users\\me\\proj';

  it('refuses an absolute path on another drive or folder', () => {
    expect(checkCommandPaths('type C:\\Windows\\x', WIN_ROOT, WIN_ROOT)).not.toBeNull();
  });

  it('allows relative paths with backslashes and a drive letter of any case', () => {
    expect(checkCommandPaths('dir src\\a.ts', WIN_ROOT, 'c:\\Users\\me\\proj')).toBeNull();
    expect(checkCommandPaths('dir C:\\Users\\me\\proj\\src', WIN_ROOT, 'c:\\Users\\me\\proj')).toBeNull();
  });

  it('refuses USERPROFILE and Set-Location outside the project', () => {
    expect(checkCommandPaths('Get-Content $env:USERPROFILE\\secret.txt', WIN_ROOT, WIN_ROOT)).not.toBeNull();
    expect(checkCommandPaths('Set-Location C:\\Windows', WIN_ROOT, WIN_ROOT)).not.toBeNull();
    expect(checkCommandPaths('Set-Location src', WIN_ROOT, WIN_ROOT)).toBeNull();
  });

  it('refuses Remove-Item and del outside the project', () => {
    expect(checkCommandPaths('Remove-Item C:\\Windows\\x', WIN_ROOT, WIN_ROOT)).not.toBeNull();
    expect(checkCommandPaths('del C:\\Temp\\x', WIN_ROOT, WIN_ROOT)).not.toBeNull();
    expect(checkCommandPaths('Remove-Item dist', WIN_ROOT, WIN_ROOT)).toBeNull();
  });
});

describe('splitShellWords and normalizeAbs', () => {
  it('removes quotes and keeps operators as word boundaries', () => {
    expect(splitShellWords('a "b c" && d').map((w) => w.text)).toEqual(['a', 'b c', 'd']);
  });

  it('marks the first word after an operator as a command', () => {
    expect(splitShellWords('cd x; ls').map((w) => w.commandStart)).toEqual([true, false, true]);
  });

  it('normalizes dot segments and drops above-root parts', () => {
    expect(normalizeAbs('/a/b/../c/./d')).toBe('/a/c/d');
    expect(normalizeAbs('C:\\Users\\x')).toBe('c:/Users/x');
  });
});
