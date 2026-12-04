import { parseConflicts, type ConflictBlock } from './conflict-parse';

const CONTEXT_LINES = 5;

function lineCount(text: string): number {
  if (!text) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) n += 1;
  }
  return n;
}

function readRange(block: ConflictBlock, totalLines: number): { start: number; end: number } {
  return {
    start: Math.max(1, block.startLine - CONTEXT_LINES),
    end: Math.min(totalLines, block.endLine + CONTEXT_LINES),
  };
}

/**
 * Short composer draft for a merge-conflict chat. Procedure lives in the system prompt.
 * Returns null when the file has no parseable conflict blocks.
 */
export function buildConflictResolveUserMessage(path: string, text: string): string | null {
  const blocks = parseConflicts(text);
  if (!blocks.length) return null;

  const first = blocks[0]!;
  const { start, end } = readRange(first, lineCount(text));
  const current = first.currentLabel || 'HEAD';
  const incoming = first.incomingLabel || 'incoming';
  const more =
    blocks.length > 1
      ? ` В файле ${blocks.length} конфликта, начни с первого.`
      : '';
  return `Разреши конфликт слияния в ${path}, строки ${start}–${end}. Стороны: ${current} и ${incoming}.${more}`;
}
