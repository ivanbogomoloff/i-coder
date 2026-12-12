const OPENING_LIMIT = 80;

/** Заголовок PDF: frontmatter `title`, иначе первый ATX-заголовок, иначе начало текста. */
export function pdfDocumentTitle(markdown: string): string {
  const { title, body } = splitFrontmatter(markdown);
  const fromMeta = plainInline(title);
  if (fromMeta) return fromMeta;
  const heading = firstAtxHeading(body);
  if (heading) return heading;
  return openingText(body);
}

function splitFrontmatter(markdown: string): { title: string; body: string } {
  const match = /^(---)\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!match) return { title: '', body: markdown };
  return { title: frontmatterTitle(match[2] ?? ''), body: markdown.slice(match[0].length) };
}

function frontmatterTitle(block: string): string {
  for (const line of block.split(/\r?\n/)) {
    const match = /^title\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    return unwrapYamlScalar((match[1] ?? '').trim());
  }
  return '';
}

function unwrapYamlScalar(value: string): string {
  if (value === '|' || value === '>' || value === '|-' || value === '>-') return '';
  const quoted =
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2);
  return quoted ? value.slice(1, -1).trim() : value;
}

function firstAtxHeading(markdown: string): string {
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (isFenceLine(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^[ \t]{0,3}#{1,6}[ \t]+(.*)$/.exec(line);
    if (!match) continue;
    const text = plainInline((match[1] ?? '').replace(/\s+#+\s*$/, ''));
    if (text) return text;
  }
  return '';
}

function openingText(markdown: string): string {
  let inFence = false;
  const lines: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (isFenceLine(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) lines.push(line);
  }
  const plain = lines.join(' ').replace(/\s+/g, ' ').trim();
  if (plain.length <= OPENING_LIMIT) return plain;
  const slice = plain.slice(0, OPENING_LIMIT);
  const word = slice.lastIndexOf(' ');
  const cut = word > Math.floor(OPENING_LIMIT * 0.6) ? slice.slice(0, word) : slice;
  return `${cut.trimEnd()}…`;
}

function isFenceLine(line: string): boolean {
  return /^[ \t]{0,3}(`{3,}|~{3,})/.test(line);
}

function plainInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
