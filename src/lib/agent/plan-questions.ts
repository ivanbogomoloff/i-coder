import type { PlanQuestion } from '../types';

export type { PlanQuestion };

const BLOCK_RE = /<plan_questions\b[^>]*>([\s\S]*?)<\/plan_questions>/gi;
const QUESTION_RE = /<question\b([^>]*)>([\s\S]*?)<\/question>/gi;
const PROMPT_RE = /<prompt\b[^>]*>([\s\S]*?)<\/prompt>/i;
const OPTION_RE = /<option\b[^>]*>([\s\S]*?)<\/option>/gi;
const ID_RE = /\bid\s*=\s*"([^"]*)"|\bid\s*=\s*'([^']*)'/i;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function cleanText(raw: string): string {
  return decodeXmlEntities(raw).replace(/\s+/g, ' ').trim();
}

function questionId(attrs: string, index: number): string {
  const match = ID_RE.exec(attrs);
  const raw = (match?.[1] ?? match?.[2] ?? '').trim();
  return raw || `q${index + 1}`;
}

function parseQuestionBlock(body: string): PlanQuestion[] {
  const questions: PlanQuestion[] = [];
  const seen = new Set<string>();
  QUESTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = QUESTION_RE.exec(body)) !== null) {
    const inner = match[2] ?? '';
    const promptMatch = PROMPT_RE.exec(inner);
    const prompt = cleanText(promptMatch?.[1] ?? inner.replace(OPTION_RE, ''));
    if (!prompt) continue;
    const options: string[] = [];
    OPTION_RE.lastIndex = 0;
    let option: RegExpExecArray | null;
    while ((option = OPTION_RE.exec(inner)) !== null) {
      const text = cleanText(option[1] ?? '');
      if (text && !options.includes(text)) options.push(text);
    }
    let id = questionId(match[1] ?? '', questions.length);
    if (seen.has(id)) id = `${id}-${questions.length + 1}`;
    seen.add(id);
    questions.push({ id, prompt, options });
  }
  return questions;
}

/** Questions from a plan-mode reply. Empty when the model did not emit `<plan_questions>`. */
export function parsePlanQuestions(raw: string): PlanQuestion[] {
  if (!raw || !/<plan_questions\b/i.test(raw)) return [];
  const questions: PlanQuestion[] = [];
  BLOCK_RE.lastIndex = 0;
  let block: RegExpExecArray | null;
  while ((block = BLOCK_RE.exec(raw)) !== null) {
    questions.push(...parseQuestionBlock(block[1] ?? ''));
  }
  return questions;
}

export function hasPlanQuestions(raw: string): boolean {
  return parsePlanQuestions(raw).length > 0;
}

/** Drop question tags so they do not land in the plan tab. */
export function stripPlanQuestions(raw: string): string {
  if (!raw) return '';
  BLOCK_RE.lastIndex = 0;
  return raw
    .replace(BLOCK_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizePlanQuestions(raw: unknown): PlanQuestion[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const questions: PlanQuestion[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.prompt !== 'string' || !row.prompt.trim()) continue;
    const options = Array.isArray(row.options)
      ? row.options.filter((option): option is string => typeof option === 'string' && !!option.trim()).map((option) => option.trim())
      : [];
    let id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : `q${questions.length + 1}`;
    if (seen.has(id)) id = `${id}-${questions.length + 1}`;
    seen.add(id);
    questions.push({ id, prompt: row.prompt.trim(), options });
  }
  return questions.length ? questions : undefined;
}

/** User turn that sends survey answers back so the model can finish the plan. */
export function formatPlanAnswersMessage(
  questions: PlanQuestion[],
  answers: Record<string, string>,
  ru: boolean,
): string {
  const lines = questions.map((question, index) => {
    const answer = (answers[question.id] ?? '').trim();
    return `${index + 1}. ${question.prompt}\n${answer}`;
  });
  const lead = ru
    ? 'Ответы на уточняющие вопросы. Дополни план после этих уточнений и выдай полный обновлённый план.'
    : 'Answers to the clarifying questions. Complete the plan after these clarifications and output the full updated plan.';
  return `${lead}\n\n${lines.join('\n\n')}`;
}

export function planAnswersComplete(questions: PlanQuestion[], answers: Record<string, string>): boolean {
  return questions.every((question) => (answers[question.id] ?? '').trim().length > 0);
}
