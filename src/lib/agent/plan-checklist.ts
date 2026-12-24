import type { PlanTaskProgress } from '../types';
import { parseDisplaySegments } from './display-segments';
import { parsePlanQuestions, stripPlanQuestions } from './plan-questions';

export type PlanTask = {
  id: string;
  action: string;
  filePath: string;
  description: string;
  completed: boolean;
  progress: PlanTaskProgress;
};

export type PlanSection = {
  title: string | null;
  taskIds: string[];
};

/** `- [ ] ACTION (`path`): desc`, or with `(File: `path`)` / `(Файл: `path`)`. Marks: space, `/`, `x`. */
export const TASK_RE =
  /^(\s*)[-*]\s*\[([ xX/])\]\s+([A-Z][A-Z0-9_]*)\s*\(\s*(?:(?:File|Файл):\s*)?`([^`]+)`\s*\):\s*(.*)$/;

const CHECKLIST_PREFIX_RE =
  /^(\s*)(?:(?:\d+[.)]\s*)?[-*]|\d+[.)])\s*\[([ xX/])\]\s+(.*)$/;

export type ParsedPlanTaskLine = {
  mark: string;
  action: string;
  filePath: string;
  description: string;
  progress: PlanTaskProgress;
};

export function normalizeAction(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed
    .toLowerCase()
    .replace(/\s+(?:in|into|to|for|в|во)$/i, '')
    .trim();

  switch (lower) {
    case 'create':
    case 'add':
    case 'new':
    case 'создать':
    case 'добавить':
      return 'CREATE';

    case 'modify':
    case 'update':
    case 'edit':
    case 'change':
    case 'implement':
    case 'patch':
    case 'fix':
    case 'refactor':
    case 'изменить':
    case 'обновить':
    case 'отредактировать':
    case 'реализовать':
    case 'исправить':
      return 'MODIFY';

    case 'delete':
    case 'remove':
    case 'drop':
    case 'удалить':
    case 'стереть':
      return 'DELETE';

    case 'rename':
    case 'move':
    case 'переименовать':
    case 'переместить':
      return 'RENAME';

    default:
      return trimmed.toUpperCase() || 'MODIFY';
  }
}

/**
 * Tolerant parser for markdown plan checklist lines.
 * A line that starts with `- [ ]` is a task even without a file path.
 * When a backtick path is present, the old ACTION / file formats still parse:
 * `- [ ] Implement in `src/game.js`: Display counter...`
 * `- [ ] CREATE `index.html`: Base page`
 */
export function parsePlanTaskLine(line: string): ParsedPlanTaskLine | null {
  const match = CHECKLIST_PREFIX_RE.exec(line);
  if (!match) return null;

  const mark = match[2];
  const rest = match[3].trim();
  if (!rest) return null;

  const b1 = rest.indexOf('`');
  if (b1 === -1) {
    return {
      mark,
      action: 'STEP',
      filePath: '',
      description: rest,
      progress: progressFromMark(mark),
    };
  }
  const b2 = rest.indexOf('`', b1 + 1);
  if (b2 === -1) {
    return {
      mark,
      action: 'STEP',
      filePath: '',
      description: rest,
      progress: progressFromMark(mark),
    };
  }

  const filePath = rest.slice(b1 + 1, b2).trim();
  if (!filePath) return null;

  const before = rest.slice(0, b1);
  let verbPart = before
    .replace(/(?:File|Файл)\s*:?/gi, '')
    .replace(/[():]/g, '')
    .trim();

  const after = rest.slice(b2 + 1);
  let description = after.replace(/^\s*\)?\s*[:\-—]?\s*/, '').trim();

  if (!verbPart) {
    const afterActionMatch = /^\s*\)?\s*([A-Za-zА-Яа-я0-9_]+)\s*[:\-—]\s*(.*)$/.exec(after);
    if (afterActionMatch) {
      verbPart = afterActionMatch[1];
      description = afterActionMatch[2].trim();
    }
  }

  const action = normalizeAction(verbPart);
  const progress = progressFromMark(mark);

  return {
    mark,
    action,
    filePath,
    description,
    progress,
  };
}

function progressFromMark(mark: string): PlanTaskProgress {
  if (mark === '/') return 'in_progress';
  if (mark.toLowerCase() === 'x') return 'completed';
  return 'pending';
}

function firstChecklistLineOutsideFence(lines: string[]): number {
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (parsePlanTaskLine(lines[i])) return i;
  }
  return -1;
}

/**
 * Opening (how the task was understood) vs stages.
 * The cut is the nearest heading before the first checklist line outside a fence;
 * that heading stays with the steps. With no checklist, the whole markdown is the opening.
 */
export function splitPlanOverview(markdown: string): { overview: string; steps: string } {
  const lines = markdown.split('\n');
  const firstTask = firstChecklistLineOutsideFence(lines);
  if (firstTask === -1) return { overview: markdown.trim(), steps: '' };

  let cut = firstTask;
  let i = firstTask - 1;
  while (i >= 0 && lines[i].trim() === '') i--;
  if (i >= 0 && /^#{1,6}\s+\S/.test(lines[i].trim())) cut = i;

  return {
    overview: lines.slice(0, cut).join('\n').trim(),
    steps: lines.slice(cut).join('\n').trim(),
  };
}

const SEARCH_REFUSAL = 'Я не выполняю поиск. У меня не подключена такая функция.';

/** True when the text is only the web-search refusal, including a streaming prefix or repeats. */
export function isSearchRefusalDraft(markdown: string): boolean {
  const text = markdown.replace(/\s+/g, ' ').trim();
  if (!text || !SEARCH_REFUSAL.startsWith(text.slice(0, Math.min(text.length, 12)))) return false;
  let rest = text;
  while (rest.startsWith(SEARCH_REFUSAL)) rest = rest.slice(SEARCH_REFUSAL.length).trim();
  return SEARCH_REFUSAL.startsWith(rest);
}

function isProjectStructureDump(raw: string): boolean {
  const text = raw.trim();
  if (!text.includes('project_structure')) return false;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed !== null && typeof parsed === 'object' && 'project_structure' in parsed;
  } catch {
    return false;
  }
}

function balancedObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Drop IDE context the model copied into the plan opening. Keep mermaid and the checklist. */
export function stripPlanContextLeak(markdown: string): string {
  const withoutFences = markdown.replace(/```[^\n]*\n([\s\S]*?)```/g, (full, body: string) => {
    const inner = body.trim();
    if (
      isProjectStructureDump(inner) ||
      /<project_structure\b/i.test(inner) ||
      /<ide_context\b/i.test(inner)
    ) {
      return '';
    }
    return full;
  });
  const withoutXml = withoutFences
    .replace(/<project_structure\b[^>]*>[\s\S]*?<\/project_structure>/gi, '')
    .replace(/<ide_context\b[^>]*>[\s\S]*?<\/ide_context>/gi, '');
  let out = '';
  for (let i = 0; i < withoutXml.length; i++) {
    if (withoutXml[i] !== '{') {
      out += withoutXml[i];
      continue;
    }
    const end = balancedObjectEnd(withoutXml, i);
    if (end < 0) {
      out += withoutXml[i];
      continue;
    }
    const slice = withoutXml.slice(i, end + 1);
    if (isProjectStructureDump(slice)) {
      i = end;
      continue;
    }
    out += slice;
    i = end;
  }
  return out
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim().replace(/^[«"]|[»"]$/g, '');
      return trimmed !== SEARCH_REFUSAL;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extract plan markdown from an assistant XML reply:
 * prefer plain-text segments; fall back to thought only if it contains checklist lines.
 */
export function extractPlanMarkdown(assistantReply: string): string {
  const segments = parseDisplaySegments(assistantReply);
  const texts = segments
    .filter((s): s is Extract<typeof s, { kind: 'text' }> => s.kind === 'text')
    .map((s) => s.body.trim())
    .filter(Boolean);
  if (texts.length) return stripPlanQuestions(stripPlanContextLeak(texts.join('\n\n')));

  const thoughts = segments
    .filter((s): s is Extract<typeof s, { kind: 'thought' }> => s.kind === 'thought')
    .map((s) => s.body.trim())
    .filter(Boolean);
  const thoughtMd = thoughts.join('\n\n').trim();
  if (thoughtMd && parsePlanTasks(thoughtMd).length > 0) {
    return stripPlanQuestions(stripPlanContextLeak(thoughtMd));
  }
  return '';
}

/** True when markdown (or an assistant reply that contains it) has a checklist task. */
export function hasPlanTasks(markdownOrReply: string): boolean {
  const extracted = extractPlanMarkdown(markdownOrReply);
  return parsePlanTasks(extracted || markdownOrReply).length > 0;
}

/**
 * Protocol wrapper only: no checklist and no plain-text plan body.
 * A `<thought>` plus `<done />` with the plan left inside the thought is empty.
 */
export function isPlanReplyEmpty(assistantReply: string): boolean {
  if (hasPlanTasks(assistantReply)) return false;
  if (parsePlanQuestions(assistantReply).length) return false;
  return !extractPlanMarkdown(assistantReply).trim();
}

export function parsePlanTasks(markdown: string): PlanTask[] {
  const tasks: PlanTask[] = [];
  let n = 0;
  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const parsed = parsePlanTaskLine(line);
    if (!parsed) continue;
    n += 1;
    tasks.push({
      id: `task-${n}`,
      action: parsed.action,
      filePath: parsed.filePath,
      description: parsed.description,
      completed: parsed.progress === 'completed',
      progress: parsed.progress,
    });
  }
  return tasks;
}

/** Split markdown into section headers + task lines for UI grouping. */
export function parsePlanSections(markdown: string, tasks: PlanTask[]): PlanSection[] {
  const byKey = new Map<string, PlanTask[]>();
  for (const t of tasks) {
    const k = `${t.action}\0${t.filePath}\0${t.description}`;
    const list = byKey.get(k) || [];
    list.push(t);
    byKey.set(k, list);
  }
  const sections: PlanSection[] = [];
  let current: PlanSection = { title: null, taskIds: [] };
  sections.push(current);

  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line.trim());
    if (heading) {
      if (current.taskIds.length || current.title != null) {
        current = { title: heading[2].trim(), taskIds: [] };
        sections.push(current);
      } else {
        current.title = heading[2].trim();
      }
      continue;
    }
    const parsed = parsePlanTaskLine(line);
    if (!parsed) continue;
    const key = `${parsed.action}\0${parsed.filePath}\0${parsed.description}`;
    const list = byKey.get(key);
    const task = list && list.shift();
    if (task && !current.taskIds.includes(task.id)) {
      current.taskIds.push(task.id);
    }
  }

  return sections.filter((s) => s.taskIds.length > 0 || s.title != null);
}

const PLAN_PREVIEW_LIMIT = 180;

/** Plain opening of a plan for the chat card. Code fences and heading marks are dropped. */
export function planChatPreview(markdown: string, limit = PLAN_PREVIEW_LIMIT): string {
  const withoutFences = markdown.replace(/```[^\n]*\n[\s\S]*?```/g, ' ');
  const fenceAt = withoutFences.search(/^```/m);
  const body = fenceAt >= 0 ? withoutFences.slice(0, fenceAt) : withoutFences;
  const plain = body
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  if (plain.length <= limit) return plain;
  const slice = plain.slice(0, limit);
  const word = slice.lastIndexOf(' ');
  const cut = word > Math.floor(limit * 0.6) ? slice.slice(0, word) : slice;
  return `${cut.trimEnd()}…`;
}

/** Display copy: `[/]` becomes a GFM checkbox so the panel can mark it in progress. */
export function planMarkdownForView(markdown: string): string {
  let inFence = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (line.trim().startsWith('```')) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(/^(\s*(?:(?:\d+[.)]\s*)?[-*]|\d+[.)])\s*)\[\/\]/, '$1[ ]');
    })
    .join('\n');
}

export function markAllTasksCompleted(tasks: PlanTask[]): PlanTask[] {
  return tasks.map((t) => ({ ...t, completed: true, progress: 'completed' as const }));
}

/** Rewrite checklist marks so stored markdown matches task progress. */
export function applyTaskProgressToMarkdown(
  markdown: string,
  tasks: Pick<PlanTask, 'action' | 'filePath' | 'description' | 'progress'>[],
): string {
  const byKey = new Map<string, Pick<PlanTask, 'action' | 'filePath' | 'description' | 'progress'>[]>();
  for (const t of tasks) {
    const k = `${t.action}\0${t.filePath}\0${t.description}`;
    const list = byKey.get(k) || [];
    list.push(t);
    byKey.set(k, list);
  }
  let inFence = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (line.trim().startsWith('```')) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      const parsed = parsePlanTaskLine(line);
      if (!parsed) return line;
      const list = byKey.get(`${parsed.action}\0${parsed.filePath}\0${parsed.description}`);
      const task = list && list.shift();
      if (!task) return line;
      const mark = task.progress === 'completed' ? 'x' : task.progress === 'in_progress' ? '/' : ' ';
      return line.replace(/\[[ xX/]\]/, `[${mark}]`);
    })
    .join('\n');
}

export function normalizeStageName(name: string): string {
  return name
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Exact heading match, or a unique prefix split on a boundary (so "Этап 1" does not hit "Этап 10"). */
export function findSectionForStage(sections: PlanSection[], name: string): PlanSection | undefined {
  const target = normalizeStageName(name);
  if (!target) return undefined;
  const titled = sections.filter((s): s is PlanSection & { title: string } => !!s.title);
  const exact = titled.find((s) => normalizeStageName(s.title) === target);
  if (exact) return exact;
  const partial = titled.filter((s) => stageNamesLooselyMatch(normalizeStageName(s.title), target));
  return partial.length === 1 ? partial[0] : undefined;
}

function stageNamesLooselyMatch(title: string, target: string): boolean {
  if (title === target) return true;
  const shorter = title.length < target.length ? title : target;
  const longer = title.length < target.length ? target : title;
  if (!longer.startsWith(shorter)) return false;
  const next = longer.charAt(shorter.length);
  return next === ':' || next === ' ' || next === '-' || next === '—' || next === '–';
}
