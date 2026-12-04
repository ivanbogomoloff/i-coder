import { describe, expect, it } from 'vitest';
import { buildConflictResolveUserMessage } from './conflict-resolve-prompt';

const SAMPLE = `<?php
class Greeter
{
    public function greet(string $name): string
    {
<<<<<<< HEAD
        return "Hello, {$name}!";
=======
        return "Hi, {$name}!";
>>>>>>> feature/greet-style
    }
}
`;

describe('buildConflictResolveUserMessage', () => {
  it('returns null when there are no conflicts', () => {
    expect(buildConflictResolveUserMessage('a.php', 'no markers')).toBeNull();
  });

  it('builds a short tag-free draft for the first conflict', () => {
    const msg = buildConflictResolveUserMessage('src/Greeter.php', SAMPLE);
    expect(msg).toBe(
      'Разреши конфликт слияния в src/Greeter.php, строки 1–13. Стороны: HEAD и feature/greet-style.',
    );
    expect(msg).not.toMatch(/<read_file|<edit_file|<answer|<done/);
  });

  it('mentions remaining conflicts when there is more than one block', () => {
    const two = `${SAMPLE}
<<<<<<< HEAD
a
=======
b
>>>>>>> other
`;
    const msg = buildConflictResolveUserMessage('src/Greeter.php', two);
    expect(msg).toContain('В файле 2 конфликта, начни с первого.');
    expect(msg).not.toMatch(/</);
  });
});
