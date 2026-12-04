import { snippet } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { EditorState, Transaction } from '@codemirror/state';

export const TEMPLATE_LANGUAGES = [
  { id: 'php', label: 'PHP' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'python', label: 'Python' },
  { id: 'go', label: 'Go' },
  { id: 'java', label: 'Java' },
  { id: 'rust', label: 'Rust' },
  { id: 'kotlin', label: 'Kotlin' },
  { id: 'csharp', label: 'C#' },
  { id: 'cpp', label: 'C/C++' },
  { id: 'dart', label: 'Dart' },
  { id: 'html', label: 'HTML' },
  { id: 'css', label: 'CSS' },
  { id: 'sql', label: 'SQL' },
  { id: 'shell', label: 'Shell' },
  { id: 'vue', label: 'Vue' },
  { id: 'svelte', label: 'Svelte' },
  { id: 'gdscript', label: 'GDScript' },
] as const;

export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number]['id'];

export type LiveTemplateChange = {
  language: TemplateLanguage;
  abbreviation: string;
  description: string;
  body: string;
  enabled: boolean;
  custom: boolean;
};

export type ResolvedLiveTemplate = LiveTemplateChange & {
  overridden: boolean;
};

type BuiltinTemplate = {
  abbreviation: string;
  description: string;
  body: string;
};

const LANGUAGE_IDS = new Set<string>(TEMPLATE_LANGUAGES.map((lang) => lang.id));

const JS_TEMPLATES: BuiltinTemplate[] = [
  { abbreviation: 'log', description: 'console.log', body: 'console.log(${0});' },
  {
    abbreviation: 'fori',
    description: 'for с индексом',
    body: 'for (let ${index} = 0; ${index} < ${end}; ${index}++) {\n\t${0}\n}',
  },
  {
    abbreviation: 'iter',
    description: 'for...of',
    body: 'for (const ${item} of ${items}) {\n\t${0}\n}',
  },
  {
    abbreviation: 'itar',
    description: 'for по массиву',
    body: 'for (let ${index} = 0; ${index} < ${array}.length; ${index}++) {\n\tconst ${item} = ${array}[${index}];\n\t${0}\n}',
  },
  {
    abbreviation: 'fun',
    description: 'function',
    body: 'function ${name}(${params}) {\n\t${0}\n}',
  },
];

const BUILTINS: Record<TemplateLanguage, BuiltinTemplate[]> = {
  php: [
    {
      abbreviation: 'fore',
      description: 'foreach',
      body: 'foreach ($${items} as $${item}) {\n\t${0}\n}',
    },
    {
      abbreviation: 'foreach',
      description: 'foreach',
      body: 'foreach ($${items} as $${item}) {\n\t${0}\n}',
    },
    {
      abbreviation: 'forek',
      description: 'foreach с ключом',
      body: 'foreach ($${items} as $${key} => $${value}) {\n\t${0}\n}',
    },
    {
      abbreviation: 'pubf',
      description: 'public function',
      body: 'public function ${name}(${params}): ${return}\n{\n\t${0}\n}',
    },
    {
      abbreviation: 'prof',
      description: 'protected function',
      body: 'protected function ${name}(${params}): ${return}\n{\n\t${0}\n}',
    },
    {
      abbreviation: 'prif',
      description: 'private function',
      body: 'private function ${name}(${params}): ${return}\n{\n\t${0}\n}',
    },
    {
      abbreviation: 'pubsf',
      description: 'public static function',
      body: 'public static function ${name}(${params}): ${return}\n{\n\t${0}\n}',
    },
    { abbreviation: 'eco', description: 'echo', body: 'echo ${0};' },
  ],
  javascript: JS_TEMPLATES,
  typescript: [
    ...JS_TEMPLATES,
    {
      abbreviation: 'int',
      description: 'interface',
      body: 'interface ${name} {\n\t${0}\n}',
    },
  ],
  python: [
    {
      abbreviation: 'main',
      description: 'main и __main__',
      body: 'def main() -> None:\n\t${0}\n\n\nif __name__ == "__main__":\n\tmain()\n',
    },
    { abbreviation: 'def', description: 'def', body: 'def ${name}(${params}):\n\t${0}' },
    { abbreviation: 'for', description: 'for', body: 'for ${item} in ${items}:\n\t${0}' },
  ],
  go: [
    {
      abbreviation: 'for',
      description: 'for',
      body: 'for ${i} := 0; ${i} < ${n}; ${i}++ {\n\t${0}\n}',
    },
    {
      abbreviation: 'forr',
      description: 'for range',
      body: 'for ${index}, ${value} := range ${items} {\n\t${0}\n}',
    },
    { abbreviation: 'err', description: 'if err return', body: 'if err != nil {\n\treturn ${0}\n}' },
    { abbreviation: 'iferr', description: 'if err', body: 'if err != nil {\n\t${0}\n}' },
  ],
  java: [
    {
      abbreviation: 'psvm',
      description: 'public static void main',
      body: 'public static void main(String[] args) {\n\t${0}\n}',
    },
    { abbreviation: 'sout', description: 'System.out.println', body: 'System.out.println(${0});' },
    { abbreviation: 'serr', description: 'System.err.println', body: 'System.err.println(${0});' },
    {
      abbreviation: 'fori',
      description: 'for с индексом',
      body: 'for (int ${i} = 0; ${i} < ${end}; ${i}++) {\n\t${0}\n}',
    },
    {
      abbreviation: 'iter',
      description: 'for-each',
      body: 'for (${type} ${item} : ${items}) {\n\t${0}\n}',
    },
  ],
  rust: [
    { abbreviation: 'fn', description: 'fn', body: 'fn ${name}(${params}) {\n\t${0}\n}' },
    { abbreviation: 'for', description: 'for', body: 'for ${item} in ${items} {\n\t${0}\n}' },
    { abbreviation: 'pln', description: 'println!', body: 'println!("${0}");' },
  ],
  kotlin: [
    { abbreviation: 'main', description: 'fun main', body: 'fun main() {\n\t${0}\n}' },
    { abbreviation: 'fun', description: 'fun', body: 'fun ${name}(${params}) {\n\t${0}\n}' },
    { abbreviation: 'for', description: 'for', body: 'for (${item} in ${items}) {\n\t${0}\n}' },
  ],
  csharp: [
    { abbreviation: 'cw', description: 'Console.WriteLine', body: 'Console.WriteLine(${0});' },
    {
      abbreviation: 'for',
      description: 'for',
      body: 'for (var ${i} = 0; ${i} < ${end}; ${i}++)\n{\n\t${0}\n}',
    },
    {
      abbreviation: 'foreach',
      description: 'foreach',
      body: 'foreach (var ${item} in ${items})\n{\n\t${0}\n}',
    },
    {
      abbreviation: 'prop',
      description: 'auto-property',
      body: 'public ${type} ${name} { get; set; }',
    },
  ],
  cpp: [
    {
      abbreviation: 'for',
      description: 'for',
      body: 'for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n\t${0}\n}',
    },
    { abbreviation: 'if', description: 'if', body: 'if (${cond}) {\n\t${0}\n}' },
  ],
  dart: [
    { abbreviation: 'main', description: 'void main', body: 'void main() {\n\t${0}\n}' },
    { abbreviation: 'for', description: 'for-in', body: 'for (var ${item} in ${items}) {\n\t${0}\n}' },
  ],
  html: [
    {
      abbreviation: 'html',
      description: 'каркас HTML',
      body: '<!DOCTYPE html>\n<html lang="en">\n<head>\n\t<meta charset="UTF-8">\n\t<title>${title}</title>\n</head>\n<body>\n\t${0}\n</body>\n</html>',
    },
    { abbreviation: 'a', description: 'ссылка', body: '<a href="${href}">${text}</a>' },
  ],
  css: [
    {
      abbreviation: 'flex',
      description: 'flex-контейнер',
      body: 'display: flex;\njustify-content: ${justify};\nalign-items: ${align};',
    },
  ],
  sql: [
    {
      abbreviation: 'sel',
      description: 'SELECT',
      body: 'SELECT ${columns}\nFROM ${table}\nWHERE ${0};',
    },
    {
      abbreviation: 'ins',
      description: 'INSERT',
      body: 'INSERT INTO ${table} (${columns})\nVALUES (${0});',
    },
  ],
  shell: [
    { abbreviation: 'if', description: 'if', body: 'if [ ${cond} ]; then\n\t${0}\nfi' },
    { abbreviation: 'for', description: 'for', body: 'for ${item} in ${items}; do\n\t${0}\ndone' },
  ],
  vue: [
    {
      abbreviation: 'for',
      description: 'v-for',
      body: '<div v-for="${item} in ${items}" :key="${item}">\n\t${0}\n</div>',
    },
    {
      abbreviation: 'cmp',
      description: 'script setup и template',
      body: '<script setup>\n${0}\n</script>\n<template>\n\n</template>\n',
    },
  ],
  svelte: [
    {
      abbreviation: 'for',
      description: 'each',
      body: '{#each ${items} as ${item}}\n\t${0}\n{/each}',
    },
    { abbreviation: 'cmp', description: 'script', body: '<script>\n\t${0}\n</script>\n' },
  ],
  gdscript: [
    { abbreviation: 'for', description: 'for', body: 'for ${item} in ${items}:\n\t${0}' },
    {
      abbreviation: 'func',
      description: 'func',
      body: 'func ${name}(${params}) -> void:\n\t${0}',
    },
  ],
};

function isTemplateLanguage(value: string): value is TemplateLanguage {
  return LANGUAGE_IDS.has(value);
}

export function templateLanguageFor(path: string | null | undefined): TemplateLanguage | null {
  if (!path) return null;
  const name = path.split(/[/\\]/).pop() ?? path;
  if (/^Dockerfile$/i.test(name) || /\.dockerfile$/i.test(name)) return null;
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  switch (ext) {
    case 'php':
    case 'phtml':
      return 'php';
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'ts':
    case 'mts':
    case 'cts':
    case 'tsx':
      return 'typescript';
    case 'py':
      return 'python';
    case 'go':
      return 'go';
    case 'java':
      return 'java';
    case 'rs':
      return 'rust';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'cs':
      return 'csharp';
    case 'c':
    case 'h':
    case 'cpp':
    case 'hpp':
    case 'cc':
    case 'cxx':
    case 'hxx':
    case 'hh':
      return 'cpp';
    case 'dart':
      return 'dart';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'sql':
      return 'sql';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ksh':
      return 'shell';
    case 'vue':
      return 'vue';
    case 'svelte':
      return 'svelte';
    case 'gd':
      return 'gdscript';
    default:
      return null;
  }
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.slice(0, max);
}

export function normalizeLiveTemplates(raw: unknown): LiveTemplateChange[] {
  if (!Array.isArray(raw)) return [];
  const out: LiveTemplateChange[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.language !== 'string' || !isTemplateLanguage(row.language)) continue;
    const abbreviation = cleanText(row.abbreviation, 32).trim();
    if (!/^[A-Za-z_][\w]*$/.test(abbreviation)) continue;
    const body = cleanText(row.body, 4000);
    if (!body.trim()) continue;
    const key = `${row.language}:${abbreviation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const custom = row.custom === true;
    const builtin = BUILTINS[row.language].some((tpl) => tpl.abbreviation === abbreviation);
    if (!custom && !builtin) continue;
    out.push({
      language: row.language,
      abbreviation,
      description: cleanText(row.description, 120),
      body,
      enabled: row.enabled !== false,
      custom,
    });
  }
  return out;
}

export function templatesFor(
  language: TemplateLanguage,
  changes: LiveTemplateChange[],
): ResolvedLiveTemplate[] {
  const overrides = new Map<string, LiveTemplateChange>();
  const custom: LiveTemplateChange[] = [];
  for (const change of changes) {
    if (change.language !== language) continue;
    if (change.custom) custom.push(change);
    else overrides.set(change.abbreviation, change);
  }
  const builtins = BUILTINS[language].map((tpl): ResolvedLiveTemplate => {
    const override = overrides.get(tpl.abbreviation);
    if (!override) {
      return { language, ...tpl, enabled: true, custom: false, overridden: false };
    }
    return {
      language,
      abbreviation: tpl.abbreviation,
      description: override.description,
      body: override.body,
      enabled: override.enabled,
      custom: false,
      overridden: true,
    };
  });
  return [
    ...builtins,
    ...custom.map((tpl) => ({ ...tpl, overridden: false })),
  ];
}

export function activeTemplates(
  language: TemplateLanguage,
  changes: LiveTemplateChange[],
): ResolvedLiveTemplate[] {
  return templatesFor(language, changes).filter((tpl) => tpl.enabled);
}

export function upsertLiveTemplate(
  changes: LiveTemplateChange[],
  next: LiveTemplateChange,
): LiveTemplateChange[] {
  const rest = changes.filter(
    (item) => !(item.language === next.language && item.abbreviation === next.abbreviation),
  );
  if (!next.custom) {
    const builtin = BUILTINS[next.language].find((tpl) => tpl.abbreviation === next.abbreviation);
    if (
      builtin &&
      next.enabled &&
      next.body === builtin.body &&
      next.description === builtin.description
    ) {
      return rest;
    }
  }
  return [...rest, next];
}

export function removeLiveTemplate(
  changes: LiveTemplateChange[],
  language: TemplateLanguage,
  abbreviation: string,
): LiveTemplateChange[] {
  return changes.filter(
    (item) => !(item.language === language && item.abbreviation === abbreviation),
  );
}

function placeholderPattern(): RegExp {
  return /[#$]\{(?:(\d+)(?::([^{}]*))?|((?:\\[{}]|[^{}])*))\}/g;
}

/** Unnumbered fields become ${1:name}, ${2:…} so ${0} stays the last stop. */
function orderSnippetStops(template: string): string {
  let max = 0;
  for (const match of template.matchAll(placeholderPattern())) {
    const seq = match[1] ? Number(match[1]) : 0;
    if (seq > max) max = seq;
  }
  const shared = new Map<string, number>();
  return template.replace(placeholderPattern(), (full, seq: string | undefined, _named, rawName: string | undefined) => {
    if (seq) return full;
    const name = (rawName ?? '').replace(/\\([{}])/g, '$1');
    let number = name ? shared.get(name) : undefined;
    if (number == null) {
      max += 1;
      number = max;
      if (name) shared.set(name, number);
    }
    return name ? `\${${number}:${name}}` : `\${${number}}`;
  });
}

function abbreviationBefore(state: EditorState, pos: number): { from: number; to: number; text: string } | null {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const match = /[A-Za-z_][\w]*$/.exec(before);
  if (!match) return null;
  return { from: pos - match[0].length, to: pos, text: match[0] };
}

function inStringOrComment(state: EditorState, pos: number): boolean {
  const node = syntaxTree(state).resolveInner(pos, -1);
  return /string|comment/i.test(node.name);
}

export function expandLiveTemplate(
  editor: { state: EditorState; dispatch: (tr: Transaction) => void },
  path: string | null | undefined,
  changes: LiveTemplateChange[],
): boolean {
  const { state } = editor;
  if (state.readOnly) return false;
  const range = state.selection.main;
  if (!range.empty) return false;
  if (inStringOrComment(state, range.head)) return false;
  const language = templateLanguageFor(path);
  if (!language) return false;
  const word = abbreviationBefore(state, range.head);
  if (!word) return false;
  const template = activeTemplates(language, changes).find((tpl) => tpl.abbreviation === word.text);
  if (!template) return false;
  snippet(orderSnippetStops(template.body))(editor, null, word.from, word.to);
  return true;
}
