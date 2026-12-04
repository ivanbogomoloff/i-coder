import { get, writable } from 'svelte/store';
import { tr } from '../i18n';
import { PLAN_MENTION_PATH } from '../plan/mention';
import type { MentionKind } from '../types';
import { ui } from './app';

export type ChatMention = {
  path: string;
  startLine?: number;
  endLine?: number;
  kind?: MentionKind;
  base?: string;
  head?: string;
  diffId?: string;
  /** Selected terminal text, only for kind `terminal`. */
  text?: string;
};

export type ChatComposer = {
  pendingInserts: ChatMention[];
  focusRequest: number;
  hasContent: boolean;
  draftText: string;
  mentions: ChatMention[];
};

export const chatComposer = writable<ChatComposer>({
  pendingInserts: [],
  focusRequest: 0,
  hasContent: false,
  draftText: '',
  mentions: [],
});

const BADGE_MAX = 25;

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

function truncate(s: string, max: number): string {
  if (max <= 0) return '';
  if (s.length <= max) return s;
  if (max <= 1) return '…';
  return `${s.slice(0, max - 1)}…`;
}

/** Visible badge text: filename (+ optional Lstart:end), ≤ 25 chars. */
/** Number of lines in a terminal selection, ignoring trailing newlines. */
export function terminalLineCount(text: string | undefined): number {
  const trimmed = (text ?? '').replace(/\n+$/, '');
  return trimmed ? trimmed.split('\n').length : 0;
}

export function badgeLabel(m: ChatMention): string {
  if (m.kind === 'compare') return tr('chat.context.compare');
  if (m.kind === 'terminal') return tr('chat.mention.terminalLines', { n: terminalLineCount(m.text) });
  if (m.kind === 'http') return tr('chat.mention.httpLines', { n: terminalLineCount(m.text) });
  if (m.kind === 'plan' && m.text && (m.startLine == null || m.endLine == null)) {
    return tr('chat.mention.planLines', { n: terminalLineCount(m.text) });
  }
  const name = m.path === PLAN_MENTION_PATH ? tr('chat.mention.planPath') : basename(m.path);
  if (m.kind === 'diff') {
    const suffix = ' diff';
    return `${truncate(name, Math.max(1, BADGE_MAX - suffix.length))}${suffix}`;
  }
  if (m.kind === 'conflict') {
    const suffix = tr('chat.mention.conflictSuffix');
    return `${truncate(name, Math.max(1, BADGE_MAX - suffix.length))}${suffix}`;
  }
  if (m.startLine == null || m.endLine == null) {
    return truncate(name, BADGE_MAX);
  }
  const suffix = ` L${m.startLine}:${m.endLine}`;
  const nameMax = Math.max(1, BADGE_MAX - suffix.length);
  return `${truncate(name, nameMax)}${suffix}`;
}

export function mentionTitle(m: ChatMention): string {
  if (m.kind === 'compare') return tr('chat.mention.compareTitle');
  if (m.kind === 'terminal') {
    const first = (m.text ?? '').split('\n').find((line) => line.trim()) ?? '';
    return tr('chat.mention.terminalTitle', { text: first.trim().slice(0, 80) });
  }
  if (m.kind === 'http') {
    const first = (m.text ?? '').split('\n').find((line) => line.trim()) ?? '';
    return tr('chat.mention.httpTitle', { text: first.trim().slice(0, 80) });
  }
  if (m.kind === 'plan') {
    const path = m.path === PLAN_MENTION_PATH ? tr('chat.mention.planPath') : m.path;
    if (m.text && (m.startLine == null || m.endLine == null)) {
      const first = m.text.split('\n').find((line) => line.trim()) ?? '';
      return tr('chat.mention.planExcerpt', { text: first.trim().slice(0, 80) });
    }
    if (m.startLine != null && m.endLine != null) return `${path}:${m.startLine}-${m.endLine}`;
    return tr('chat.mode.plan');
  }
  if (m.kind === 'diff') return `diff ${m.path}`;
  if (m.kind === 'conflict') return tr('chat.mention.conflicts', { path: m.path });
  if (m.startLine != null && m.endLine != null) return `${m.path}:${m.startLine}-${m.endLine}`;
  return m.path;
}

export function normalizeMention(input: string | ChatMention): ChatMention {
  if (typeof input === 'string') return { path: input };
  return {
    path: input.path,
    startLine: input.startLine,
    endLine: input.endLine,
    kind: input.kind,
    base: input.base,
    head: input.head,
    diffId: input.diffId,
    text: input.text,
  };
}

/** Queue a mention badge for ChatInput (file tree, tabs, editor). Opens the chat if it is collapsed. */
export function appendMention(input: string | ChatMention) {
  const mention = normalizeMention(input);
  if (!get(ui).rightVisible) {
    ui.update((u) => ({ ...u, rightVisible: true }));
  }
  chatComposer.update((c) => ({
    ...c,
    pendingInserts: [...c.pendingInserts, mention],
    focusRequest: c.focusRequest + 1,
  }));
}

export function takePendingInserts(): ChatMention[] {
  // Don't call update when empty — Svelte notifies object stores even for same ref.
  const current = get(chatComposer);
  if (!current.pendingInserts.length) return [];

  let taken: ChatMention[] = [];
  chatComposer.update((c) => {
    taken = c.pendingInserts;
    return { ...c, pendingInserts: [] };
  });
  return taken;
}

export function setComposerHasContent(hasContent: boolean) {
  if (get(chatComposer).hasContent === hasContent) return;
  chatComposer.update((c) => ({ ...c, hasContent }));
}

export function setComposerDraft(draftText: string, mentions: ChatMention[], imageCount = 0) {
  const cur = get(chatComposer);
  const hasContent = !!draftText.trim() || mentions.length > 0 || imageCount > 0;
  const sameMentions =
    cur.mentions.length === mentions.length &&
    cur.mentions.every(
      (m, i) =>
        m.path === mentions[i]?.path &&
        m.startLine === mentions[i]?.startLine &&
        m.endLine === mentions[i]?.endLine &&
        m.kind === mentions[i]?.kind &&
        m.base === mentions[i]?.base &&
        m.head === mentions[i]?.head &&
        m.diffId === mentions[i]?.diffId &&
        m.text === mentions[i]?.text,
    );
  if (cur.draftText === draftText && sameMentions && cur.hasContent === hasContent) return;
  chatComposer.update((c) => ({ ...c, draftText, mentions, hasContent }));
}
