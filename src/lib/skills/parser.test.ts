import { describe, expect, it } from 'vitest';
import { parseSkillMarkdown } from './parser';

describe('parseSkillMarkdown', () => {
  it('reads the frontmatter and leaves the body', () => {
    const parsed = parseSkillMarkdown(
      '---\nname: "Review"\ndescription: Проверить diff\n---\nСмотри изменения.\n',
      'folder',
    );
    expect(parsed).toEqual({
      name: 'Review',
      description: 'Проверить diff',
      body: 'Смотри изменения.',
    });
  });

  it('uses the directory name when the frontmatter has no name', () => {
    const parsed = parseSkillMarkdown('Просто инструкция', 'review');
    expect(parsed.name).toBe('review');
    expect(parsed.body).toBe('Просто инструкция');
    expect(parsed.error).toBeUndefined();
  });

  it('rejects a name that cannot be used as an id', () => {
    const parsed = parseSkillMarkdown('---\nname: "../secret"\n---\nbody', 'folder');
    expect(parsed.error).toBe('Некорректное имя скилла');
    expect(parsed.name).toBe('folder');
  });
});
