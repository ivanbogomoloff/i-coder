export type ParsedSkill = {
  name: string;
  description: string;
  body: string;
  error?: string;
};

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function scalar(frontmatter: string, key: string): string {
  const match = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(frontmatter);
  if (!match) return '';
  let value = match[1].trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }
  return value.trim();
}

/** Read the name and description from SKILL.md. The directory name fills a missing name. */
export function parseSkillMarkdown(text: string, fallbackName: string): ParsedSkill {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const frontmatter = match?.[1] ?? '';
  const body = (match ? text.slice(match[0].length) : text).trim();
  const name = scalar(frontmatter, 'name') || fallbackName;
  const description = scalar(frontmatter, 'description');
  if (!NAME_RE.test(name)) {
    return { name: fallbackName || 'skill', description, body, error: 'Некорректное имя скилла' };
  }
  return { name, description, body };
}
