import { describe, expect, it } from 'vitest';
import { templateHighlight } from './languages';

const off = { symfony: false, laravel: false };

describe('templateHighlight', () => {
  it('highlights twig and blade only when that framework is on', () => {
    expect(templateHighlight('templates/page.html.twig', off)).toBeNull();
    expect(templateHighlight('templates/page.html.twig', { symfony: true, laravel: false })).toBe('twig');
    expect(templateHighlight('resources/views/users/index.blade.php', off)).toBeNull();
    expect(templateHighlight('resources/views/users/index.blade.php', { symfony: false, laravel: true })).toBe(
      'blade',
    );
    expect(templateHighlight('src/User.php', { symfony: true, laravel: true })).toBeNull();
  });
});
