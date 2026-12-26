/** One spent agent iteration. A reply with several tags still counts as one step. */
export type StepKind =
  | 'read'
  | 'search'
  | 'list'
  | 'edit'
  | 'command'
  | 'browser'
  | 'web'
  | 'mcp'
  | 'http'
  | 'db'
  | 'empty'
  | 'switch'
  | 'idle'
  | 'parse'
  | 'compact';

/** Why the run stopped before `<done />`. */
export type StepStopReason = 'budget' | 'nudge' | 'parse' | 'correction' | 'loop';

/** Second identical tool step warns. The third asks the model to change approach. */
export const IDENTICAL_STEP_WARN_AT = 2;
export const IDENTICAL_STEP_BREAK_AT = 3;
/** Safety stop if the same call still executed this many times. The usual stop is a repeated refuse. */
export const IDENTICAL_STEP_STOP_AT = 4;
/** After a refuse, one more identical attempt stops the run. */
export const LOOP_REFUSE_STOP_AT = 2;
/** Browser-only steps in a row, with no file or shell action between them. */
export const MAX_BROWSER_STEPS_WITHOUT_EDIT = 8;

export const LOOP_WARN_RU =
  'Повтор того же вызова с тем же результатом. Не вызывай этот инструмент снова без нового действия: поправь код, открой другую страницу, перейди в терминал или кратко отчитайся пользователю.';
export const LOOP_WARN_EN =
  'That call returned the same result again. Do not repeat it without a new action: edit the code, open another page, switch to the terminal, or give the user a short report.';

function loopCallLabel(result: { toolName: string; path?: string }): string {
  const path = result.path?.trim() ?? '';
  return path ? `${result.toolName} ${path}` : result.toolName;
}

/** Strong warning after the third identical tool step. The run continues so the model can change approach. */
export function formatLoopBreakWarning(
  results: { toolName: string; path?: string }[],
  ru: boolean,
): string {
  const quoted = results.map((result) => `"${loopCallLabel(result)}"`).join(', ');
  if (ru) {
    return `[SYSTEM WARNING: LOOP DETECTED] Ты вызвал ${quoted} с теми же аргументами 3 раза подряд и получил одинаковый результат. Повторять это действие бессмысленно. Остановись, проанализируй причину неудачи и выбери принципиально другой инструмент или подход. Если решения нет — вернись к пользователю и опиши проблему.`;
  }
  return `[SYSTEM WARNING: LOOP DETECTED] You called ${quoted} with the same arguments 3 times in a row and got the same result. Repeating this action is pointless. Stop, analyze why it failed, and choose a fundamentally different tool or approach. If there is no solution, return to the user and describe the problem.`;
}

/** Call identity without the result body, so a refuse cannot look like a new step. */
export function toolCallKey(calls: { toolName: string; path?: string }[]): string {
  if (!calls.length) return '';
  return calls.map((call) => `${call.toolName}|${call.path ?? ''}`).join('\n');
}

/** Tool error returned when the model repeats a call that is already blocked. */
export function formatLoopRefuse(
  results: { toolName: string; path?: string }[],
  ru: boolean,
): string {
  const toolName = results[0]?.toolName ?? 'tool';
  return `Error (${toolName}): ${formatLoopBreakWarning(results, ru)}`;
}

export type RepetitionState = { fingerprint: string; streak: number };

/** Seconds in a still-running poll change every turn and must not hide a repeated result. */
function fingerprintBody(toolName: string, content: string): string {
  let text = content;
  if (toolName === 'poll_command' || toolName === 'run_command') {
    text = text
      .replace(/<elapsed_sec>\s*\d+\s*<\/elapsed_sec>/gi, '<elapsed_sec></elapsed_sec>')
      .replace(/still running after \d+ seconds/gi, 'still running after seconds');
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 400);
}

/** Tool name, path, and a short normalized result. Empty when the step ran no tool. */
export function toolStepFingerprint(
  results: { toolName: string; path?: string; content: string }[],
): string {
  if (!results.length) return '';
  return results
    .map((result) => {
      const body = fingerprintBody(result.toolName, result.content);
      return `${result.toolName}|${result.path ?? ''}|${body}`;
    })
    .join('\n');
}

/** Consecutive identical tool steps. A step with no tool resets the streak. */
export function advanceRepetition(
  prev: RepetitionState | null,
  fingerprint: string,
): RepetitionState | null {
  if (!fingerprint) return null;
  if (prev?.fingerprint === fingerprint) return { fingerprint, streak: prev.streak + 1 };
  return { fingerprint, streak: 1 };
}

export function repetitionAction(streak: number): 'ok' | 'warn' | 'break' | 'stop' {
  if (streak >= IDENTICAL_STEP_STOP_AT) return 'stop';
  if (streak >= IDENTICAL_STEP_BREAK_AT) return 'break';
  if (streak >= IDENTICAL_STEP_WARN_AT) return 'warn';
  return 'ok';
}

export function loopRefuseAction(refuseCount: number): 'refuse' | 'stop' {
  return refuseCount >= LOOP_REFUSE_STOP_AT ? 'stop' : 'refuse';
}

export function isBrowserOnlyResults(results: { toolName: string }[]): boolean {
  return results.length > 0 && results.every((result) => result.toolName.startsWith('browser_'));
}

/**
 * True when a `run_command` result needs another model turn: non-zero exit or a hard Error.
 * Successful commands and skipped extras do not count.
 */
export function isFailedCommandResult(r: { toolName: string; content: string }): boolean {
  if (r.toolName !== 'run_command') return false;
  const text = r.content.trim();
  if (/^Error\b/i.test(text)) return true;
  const match = text.match(/<exit_code>\s*(-?\d+)\s*<\/exit_code>/i);
  if (!match) return false;
  return Number(match[1]) !== 0;
}

export function isFailedBrowserResult(r: { toolName: string; content: string }): boolean {
  if (!r.toolName.startsWith('browser_')) return false;
  return /^Error\b/i.test(r.content.trim());
}

/** Protocol parse failure, refused switch_mode, a failed command, or a failed browser action. */
export function isSelfCorrectionStep(opts: {
  parseErrors: boolean;
  switchModeError?: boolean;
  results?: { toolName: string; content: string }[];
}): boolean {
  if (opts.parseErrors || opts.switchModeError) return true;
  return (opts.results ?? []).some(
    (result) => isFailedCommandResult(result) || isFailedBrowserResult(result),
  );
}

const EDIT_TOOLS = new Set([
  'create_file',
  'edit_file',
  'write_file',
  'apply_patch',
  'delete_file',
  'delete_directory',
  'rename_file',
]);

const BROWSER_TOOLS = new Set([
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_key',
  'browser_scroll',
]);

export function kindOfTool(name: string): StepKind | null {
  switch (name) {
    case 'read_file':
      return 'read';
    case 'search_code':
      return 'search';
    case 'list_directory':
    case 'list_dir':
      return 'list';
    case 'run_command':
    case 'poll_command':
      return 'command';
    case 'web_search':
    case 'fetch_page_text':
      return 'web';
    case 'use_mcp_tool':
      return 'mcp';
    case 'http_request':
      return 'http';
    case 'db':
      return 'db';
    default:
      if (EDIT_TOOLS.has(name)) return 'edit';
      if (BROWSER_TOOLS.has(name)) return 'browser';
      return null;
  }
}

/** Extra tags the executor refused. They do not define the step when another tool ran. */
export function isSkippedTool(content: string): boolean {
  return /not executed|\bSkipped\b|один шаг — один тег/i.test(content);
}

/** Bucket of the tool that actually ran. Falls back to the first known tag. */
export function stepKindFromTools(
  results: { toolName: string; content: string }[],
): StepKind | null {
  const tagged = results
    .map((result) => ({ kind: kindOfTool(result.toolName), skipped: isSkippedTool(result.content) }))
    .filter((result): result is { kind: StepKind; skipped: boolean } => result.kind != null);
  const ran = tagged.filter((result) => !result.skipped);
  return (ran[0] ?? tagged[0])?.kind ?? null;
}

/**
 * One step, one bucket. An executed tool wins. A `<context_tag>` summary with no
 * tool is compaction. Parse errors are next. Anything else is a step with no action.
 */
export function classifyModelStep(opts: {
  results: { toolName: string; content: string }[];
  parseErrors: boolean;
  compacted: boolean;
  /** A `<switch_mode>` the client accepted, with no tool in the same reply. */
  switched?: boolean;
}): StepKind {
  const kind = stepKindFromTools(opts.results);
  if (kind) return kind;
  if (opts.switched) return 'switch';
  if (opts.compacted) return 'compact';
  if (opts.parseErrors) return 'parse';
  return 'idle';
}

const ORDER: StepKind[] = [
  'read',
  'search',
  'list',
  'edit',
  'command',
  'browser',
  'web',
  'mcp',
  'http',
  'db',
  'empty',
  'switch',
  'idle',
  'parse',
  'compact',
];

const LABEL_RU: Record<StepKind, string> = {
  read: 'Чтение',
  search: 'Поиск',
  list: 'Каталоги',
  edit: 'Правки',
  command: 'Команды',
  browser: 'Браузер',
  web: 'Сеть',
  mcp: 'MCP',
  http: 'HTTP',
  db: 'Запросы к БД',
  empty: 'Пустой ответ',
  switch: 'Переключение',
  idle: 'Без действия',
  parse: 'Ошибка разбора',
  compact: 'Сжатие контекста',
};

const LABEL_EN: Record<StepKind, string> = {
  read: 'Reads',
  search: 'Searches',
  list: 'Directories',
  edit: 'Edits',
  command: 'Commands',
  browser: 'Browser',
  web: 'Web',
  mcp: 'MCP',
  http: 'HTTP',
  db: 'Database queries',
  empty: 'Empty replies',
  switch: 'Switches',
  idle: 'No action',
  parse: 'Parse errors',
  compact: 'Context compaction',
};

function lowerFirst(label: string): string {
  if (label === 'MCP' || label === 'HTTP') return label;
  return label.charAt(0).toLowerCase() + label.slice(1);
}

function tally(spent: StepKind[], ru: boolean): string {
  const counts = new Map<StepKind, number>();
  for (const kind of spent) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const parts: string[] = [];
  for (const kind of ORDER) {
    const count = counts.get(kind);
    if (!count) continue;
    const label = ru ? LABEL_RU[kind] : LABEL_EN[kind];
    parts.push(`${parts.length ? lowerFirst(label) : label} — ${count}`);
  }
  return parts.join(', ');
}

function headline(opts: {
  reason: StepStopReason;
  plan: boolean;
  ru: boolean;
  used: number;
  limit: number;
}): string {
  const { reason, plan, ru, used, limit } = opts;
  if (ru) {
    const tail = plan
      ? 'план не завершён.'
      : 'ответ не завершён. Попросите модель продолжить.';
    if (reason === 'budget') return `😕 Лимит шагов исчерпан (${used} из ${limit}), ${tail}`;
    if (reason === 'nudge') {
      return `😕 Модель несколько раз ответила без действия (${used} из ${limit}), ${tail}`;
    }
    if (reason === 'correction') {
      return `😕 Лимит самокоррекций исчерпан (${used} из ${limit}), ${tail}`;
    }
    if (reason === 'loop') {
      return `😕 Прогон остановлен: действия зациклились (${used} из ${limit}), ${tail}`;
    }
    return `😕 Ответы не удалось разобрать (${used} из ${limit}), ${tail}`;
  }
  const tail = plan
    ? 'the plan was not finished.'
    : 'the reply was not finished. Ask the model to continue.';
  if (reason === 'budget') return `😕 Step limit reached (${used} of ${limit}); ${tail}`;
  if (reason === 'nudge') {
    return `😕 The model replied without an action several times (${used} of ${limit}); ${tail}`;
  }
  if (reason === 'correction') {
    return `😕 Self-correction limit reached (${used} of ${limit}); ${tail}`;
  }
  if (reason === 'loop') {
    return `😕 The run stopped because the actions looped (${used} of ${limit}); ${tail}`;
  }
  return `😕 Replies could not be parsed (${used} of ${limit}); ${tail}`;
}

/** Stop message: why the run ended, how many steps were used, and the non-zero buckets. */
export function formatStepStop(opts: {
  reason: StepStopReason;
  spent: StepKind[];
  limit: number;
  /** Overrides spent.length — used for the self-correction cap. */
  used?: number;
  plan: boolean;
  ru: boolean;
}): string {
  const line = headline({
    reason: opts.reason,
    plan: opts.plan,
    ru: opts.ru,
    used: opts.used ?? opts.spent.length,
    limit: opts.limit,
  });
  const detail = tally(opts.spent, opts.ru);
  return detail ? `${line}\n${detail}` : line;
}
