/**
 * Разбор маркеров конфликта слияния (`<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`).
 * Чистые функции без DOM и стора: ими пользуются скан проекта, CodeMirror-расширение и тесты.
 * Номера строк 1-based.
 */

export type ConflictAction = 'current' | 'incoming' | 'both';

export type ConflictBlock = {
  /** Строка маркера `<<<<<<<`. */
  startLine: number;
  /** Строка маркера `|||||||` (diff3). Null, если base-секции нет. */
  baseLine: number | null;
  /** Строка маркера `=======`. */
  separatorLine: number;
  /** Строка маркера `>>>>>>>`. */
  endLine: number;
  /** Подпись стороны current (обычно `HEAD`). Пусто, если не указана. */
  currentLabel: string;
  /** Подпись стороны incoming (имя ветки). Пусто, если не указана. */
  incomingLabel: string;
};

const START = /^<{7}(?=\s|$)/;
const BASE = /^\|{7}(?=\s|$)/;
const SEPARATOR = /^={7}\s*$/;
const END = /^>{7}(?=\s|$)/;

function labelAfter(line: string, marker: number): string {
  return line.slice(marker).trim();
}

/**
 * Все полные блоки конфликта в тексте. Незакрытый блок (нет `>>>>>>>`) пропускается,
 * как и блок, в котором встретился новый `<<<<<<<` до закрытия предыдущего.
 */
export function parseConflicts(text: string): ConflictBlock[] {
  if (!text.includes('<<<<<<<')) return [];
  const lines = text.split('\n');
  const blocks: ConflictBlock[] = [];

  let current: Partial<ConflictBlock> & { startLine: number } | null = null;
  let phase: 'current' | 'base' | 'incoming' = 'current';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    const lineNo = i + 1;

    if (START.test(line)) {
      current = { startLine: lineNo, baseLine: null, currentLabel: labelAfter(line, 7) };
      phase = 'current';
      continue;
    }
    if (!current) continue;

    if (BASE.test(line) && phase === 'current') {
      current.baseLine = lineNo;
      phase = 'base';
      continue;
    }
    if (SEPARATOR.test(line) && phase !== 'incoming') {
      current.separatorLine = lineNo;
      phase = 'incoming';
      continue;
    }
    if (END.test(line) && phase === 'incoming' && current.separatorLine !== undefined) {
      blocks.push({
        startLine: current.startLine,
        baseLine: current.baseLine ?? null,
        separatorLine: current.separatorLine,
        endLine: lineNo,
        currentLabel: current.currentLabel ?? '',
        incomingLabel: labelAfter(line, 7),
      });
      current = null;
    }
  }

  return blocks;
}

/** Число блоков конфликта. Файл без маркеров возвращает 0. */
export function countConflicts(text: string): number {
  return parseConflicts(text).length;
}

/**
 * Применяет действие к одному блоку и возвращает новый текст.
 * current — строки между `<<<<<<<` и (`|||||||` или `=======`).
 * incoming — строки между `=======` и `>>>>>>>`.
 * both — current, затем incoming. Секция base (diff3) удаляется в любом случае.
 */
export function resolveConflict(text: string, block: ConflictBlock, action: ConflictAction): string {
  const lines = text.split('\n');
  const currentEnd = block.baseLine ?? block.separatorLine;
  const currentLines = lines.slice(block.startLine, currentEnd - 1);
  const incomingLines = lines.slice(block.separatorLine, block.endLine - 1);

  const replacement =
    action === 'current'
      ? currentLines
      : action === 'incoming'
        ? incomingLines
        : [...currentLines, ...incomingLines];

  lines.splice(block.startLine - 1, block.endLine - block.startLine + 1, ...replacement);
  return lines.join('\n');
}

/**
 * Применяет действие ко всем блокам файла. Идёт с конца, чтобы номера строк
 * ещё не обработанных блоков оставались валидными.
 */
export function resolveAllConflicts(text: string, action: ConflictAction): string {
  const blocks = parseConflicts(text);
  let result = text;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    result = resolveConflict(result, blocks[i], action);
  }
  return result;
}
