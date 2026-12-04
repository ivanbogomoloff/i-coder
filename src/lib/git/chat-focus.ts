import { get } from 'svelte/store';
import { getWorkspace } from '../fs/store';
import { openFiles } from '../fs/editor';
import type { ChatMention } from '../stores/composer';
import { compareMode, compareStats, type CompareMode, type CompareStat } from './compare';
import { COMPARE_TAB } from './compare-id';
import { diffTabs, type DiffDocument } from './diff-tab';
import { blobText } from './repo';
import { unifiedDiff } from './unified-diff';
import { parseConflicts } from './merge/conflict-parse';

export const COMPARE_MENTION_PATH = COMPARE_TAB;

export function compareChatMention(): ChatMention {
  return { path: COMPARE_MENTION_PATH, kind: 'compare' };
}

export function diffChatMention(
  doc: Pick<DiffDocument, 'id' | 'path' | 'leftOid' | 'rightOid'>,
): ChatMention {
  return {
    kind: 'diff',
    path: doc.path,
    base: doc.leftOid,
    head: doc.rightOid,
    diffId: doc.id,
  };
}

export function compareFileDiffMention(path: string, baseOid: string, headOid: string): ChatMention {
  return { kind: 'diff', path, base: baseOid, head: headOid };
}

/** Бейдж «Разрешить конфликты в чате» для файла. Тело файла в бейдж не входит. */
export function conflictChatMention(path: string): ChatMention {
  return { path, kind: 'conflict' };
}

/** Строки маркеров конфликта в файле. Текст самих сторон не включается. */
export function formatConflictStructure(path: string, text: string, ru = true): string {
  const head = ru ? `Конфликты слияния: ${path}` : `Merge conflicts: ${path}`;
  const blocks = parseConflicts(text);
  if (!blocks.length) return `${head}\n${ru ? '(конфликтов нет)' : '(no conflicts)'}`;
  const line = ru ? 'стр.' : 'line';
  const rows = blocks.map((block, i) => {
    const marks = [`<<< ${line} ${block.startLine}`];
    if (block.baseLine !== null) marks.push(`||| ${line} ${block.baseLine}`);
    marks.push(`=== ${line} ${block.separatorLine}`, `>>> ${line} ${block.endLine}`);
    const sides = block.currentLabel || block.incomingLabel
      ? `  (${block.currentLabel || 'current'} / ${block.incomingLabel || 'incoming'})`
      : '';
    return `${ru ? 'Блок' : 'Block'} ${i + 1}: ${marks.join(', ')}${sides}`;
  });
  return `${head}\n${rows.join('\n')}`;
}

/** Change list for the compare badge. File bodies are not included. */
export function formatCompareStructure(
  mode: CompareMode,
  stats: Record<string, CompareStat>,
  ru = true,
): string {
  const title =
    mode.kind === 'branches'
      ? `${mode.source} → ${mode.target}`
      : mode.kind === 'worktree'
        ? mode.scope === 'modified'
          ? ru
            ? 'Изменённые'
            : 'Modified'
          : ru
            ? 'Индекс'
            : 'Staged'
        : mode.label;
  const head = ru ? `Сравнение: ${title}` : `Compare: ${title}`;
  const rows = Object.entries(stats)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, stat]) =>
      stat.binary
        ? `${path}  ${ru ? 'бинарный' : 'binary'}`
        : `${path}  +${stat.added} −${stat.deleted}`,
    );
  const empty = ru ? '(нет изменений)' : '(no changes)';
  return `${head}\n${rows.length ? rows.join('\n') : empty}`;
}

async function readWorktree(path: string): Promise<string> {
  const open = get(openFiles).find((file) => file.path === path);
  if (open) return open.content;
  const fs = getWorkspace();
  if (!fs) return '';
  try {
    return await fs.readFile(path);
  } catch {
    return '';
  }
}

/** Text for a diff or compare mention. Null means this mention is an ordinary file. */
export async function focusMentionText(mention: ChatMention, ru = true): Promise<string | null> {
  if (mention.kind === 'compare') {
    const mode = get(compareMode);
    if (!mode) return '';
    return formatCompareStructure(mode, get(compareStats), ru);
  }
  if (mention.kind === 'conflict') {
    return formatConflictStructure(mention.path, await readWorktree(mention.path), ru);
  }
  if (mention.kind !== 'diff') return null;

  if (mention.diffId) {
    const doc = get(diffTabs)[mention.diffId];
    if (doc && !doc.loading) {
      if (doc.error) return `${doc.path}: ${doc.error}`;
      return unifiedDiff(doc.path, doc.before, doc.after);
    }
  }

  const head = mention.head ?? '';
  const base = mention.base ?? '';
  if (!head && !base) return '';
  if (head === 'work') {
    const before = base ? await blobText(base, mention.path) : '';
    const after = await readWorktree(mention.path);
    return unifiedDiff(mention.path, before, after);
  }
  const before = base ? await blobText(base, mention.path) : '';
  const after = head ? await blobText(head, mention.path) : '';
  return unifiedDiff(mention.path, before, after);
}
