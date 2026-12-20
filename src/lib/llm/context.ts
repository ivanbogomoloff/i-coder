import type { ChatMode, ContextItem, LlmModel, ProviderId } from '../types';
import {
  buildSystemPrompt,
  buildSystemPromptSections,
  type AttachedFile,
  type OpenFileRef,
  type SystemPromptSectionId,
} from '../agent/system-prompt';
import type { HostEnvironmentPrompt } from '../agent/host-environment';
import type { FsNode } from '../fs/workspace';
import type { AnyWorkspaceFs } from '../fs/store';
import { isPathSendable, prepareContextFile, type PrepareContextResult } from './context-filter';
import type { GitIgnoreMatcher } from './gitignore';
import type { ChatMention } from '../stores/composer';
import type { OpenFile } from '../fs/editor';
import { COMPARE_MENTION_PATH, focusMentionText } from '../git/chat-focus';
import { TERMINAL_MENTION_MAX_CHARS } from '../terminal/selection-mention';
import { HTTP_MENTION_MAX_CHARS } from '../http-client/response-mention';
import { planMentionBody } from '../plan/mention';

/** Default when model.contextWindow is empty (Lite / BYOK). */
export const DEFAULT_CONTEXT_WINDOW = 128_000;

/** Default context for i-coder Pro when model.contextWindow is empty. */
export const ICODER_PRO_CONTEXT_WINDOW = 256_000;

export const PROJECT_STRUCTURE_NODE_CAP = 500;

export function resolveContextWindow(
  model: Pick<LlmModel, 'contextWindow' | 'provider'> | null | undefined,
): number {
  const n = model?.contextWindow;
  if (n != null && Number.isFinite(n) && n > 0) return Math.floor(n);
  if (model?.provider === 'icoder_pro') return ICODER_PRO_CONTEXT_WINDOW;
  return DEFAULT_CONTEXT_WINDOW;
}

/** Rough token estimate (chars / 4). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function formatTokenCount(n: number): string {
  if (n < 1000) return String(Math.max(0, Math.round(n)));
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n / 1000)}k`;
}

/** Flatten tree paths (legacy helpers / tests). */
export function pathsFromTree(nodes: FsNode[], max = 250): string[] {
  const out: string[] = [];
  const walk = (list: FsNode[]) => {
    for (const n of list) {
      if (out.length >= max) return;
      out.push(n.path + (n.kind === 'directory' ? '/' : ''));
      if (n.children?.length) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

/**
 * Ancestor directory paths of a file (e.g. a/b/c.ts → ["a", "a/b"]).
 * Used so active file chains + siblings appear even if UI-collapsed.
 */
export function ancestorDirsOf(filePath: string | null | undefined): string[] {
  if (!filePath) return [];
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length < 2) return [];
  const out: string[] = [];
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    out.push(acc);
  }
  return out;
}

export type FormatProjectStructureOpts = {
  expanded?: Record<string, boolean>;
  /** Primary active file (focused pane). */
  activeFile?: string | null;
  /** Extra files whose ancestor dirs should also be force-expanded (e.g. other pane). */
  activeFiles?: (string | null | undefined)[];
  maxNodes?: number;
};

/**
 * Nested XML project structure for the system prompt.
 * Root entries always listed; nested children only when the directory is
 * expanded in the UI or is an ancestor of an active file. Soft-caps at maxNodes.
 */
export function formatProjectStructure(
  nodes: FsNode[],
  opts: FormatProjectStructureOpts = {},
): string {
  const maxNodes = opts.maxNodes ?? PROJECT_STRUCTURE_NODE_CAP;
  const uiExpanded = opts.expanded ?? {};
  const forced = new Set(ancestorDirsOf(opts.activeFile));
  for (const p of opts.activeFiles ?? []) {
    for (const d of ancestorDirsOf(p)) forced.add(d);
  }
  const isExpanded = (path: string) => !!uiExpanded[path] || forced.has(path);

  let count = 0;
  const lines: string[] = [];

  const walk = (list: FsNode[], indent: string) => {
    for (const n of list) {
      if (n.ignored) continue;
      if (count >= maxNodes) {
        lines.push(`${indent}…`);
        return;
      }
      count += 1;
      if (n.kind === 'directory') {
        if (isExpanded(n.path)) {
          lines.push(`${indent}- ${n.name}/`);
          if (n.children?.length) walk(n.children, `${indent}  `);
        } else {
          lines.push(`${indent}- ${n.name}/ (collapsed)`);
        }
      } else {
        lines.push(`${indent}- ${n.name}`);
      }
    }
  };

  walk(nodes, '  ');
  return `<project_structure>\n${lines.join('\n')}\n</project_structure>`;
}

export type ChatMessageTokenStats = {
  outgoing: number;
  incoming: number;
  total: number;
};

export type HistoryTokenMessage = {
  role: string;
  content: string;
  toolName?: string;
};

export type HistoryTokenSlice = {
  id: string;
  label: string;
  tokens: number;
  /** Share of incoming + outgoing, including the attached index block. */
  share: number;
};

export type HistoryTokenStats = {
  incoming: number;
  outgoing: number;
  total: number;
  slices: HistoryTokenSlice[];
};

const HISTORY_TOOL_LABELS: Record<string, string> = {
  read_file: 'Прочитал файл',
  create_file: 'Создал файл',
  edit_file: 'Изменил файл',
  list_directory: 'Список каталога',
  list_dir: 'Список каталога',
  delete_directory: 'Удалил каталог',
  delete_file: 'Удалил файл',
  rename_file: 'Переместил файл',
  start_stage: 'Начал этап',
  complete_stage: 'Завершил этап',
  write_file: 'Записал файл',
  apply_patch: 'Патч применён',
  run_command: 'Команда в терминале',
};

/**
 * Cumulative chat token estimate: user/tool (+ draft) as outgoing,
 * assistant (+ streaming) as incoming. Skips system/error.
 * `codeIndexBlock` is the preview attached to the current request, counted once.
 */
export function estimateChatMessageTokenStats(
  messages: HistoryTokenMessage[],
  opts?: { draftText?: string; streamingText?: string; codeIndexBlock?: string },
): ChatMessageTokenStats {
  let outgoing = 0;
  let incoming = 0;
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'error') continue;
    const n = estimateTokens(m.content);
    if (m.role === 'assistant') incoming += n;
    else if (m.role === 'user' || m.role === 'tool') outgoing += n;
  }
  if (opts?.draftText?.trim()) outgoing += estimateTokens(opts.draftText.trim());
  if (opts?.streamingText) incoming += estimateTokens(opts.streamingText);
  outgoing += estimateTokens(opts?.codeIndexBlock ?? '');
  return { outgoing, incoming, total: outgoing + incoming };
}

/**
 * Whole chat history split into incoming and outgoing, then into shares
 * (user, assistant, one bucket per tool, and the attached index preview).
 */
export function estimateHistoryTokenStats(
  messages: HistoryTokenMessage[],
  opts?: { codeIndexBlock?: string },
): HistoryTokenStats {
  let user = 0;
  let assistant = 0;
  const tools = new Map<string, number>();
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'error') continue;
    const n = estimateTokens(m.content);
    if (!n) continue;
    if (m.role === 'assistant') assistant += n;
    else if (m.role === 'user') user += n;
    else if (m.role === 'tool') {
      const name = m.toolName?.trim() || 'tool';
      tools.set(name, (tools.get(name) ?? 0) + n);
    }
  }
  const indexTokens = estimateTokens(opts?.codeIndexBlock ?? '');
  const incoming = assistant;
  const outgoing =
    user + indexTokens + [...tools.values()].reduce((sum, n) => sum + n, 0);
  const total = incoming + outgoing;
  const raw: { id: string; label: string; tokens: number }[] = [];
  if (user) raw.push({ id: 'user', label: 'Пользователь', tokens: user });
  if (assistant) raw.push({ id: 'assistant', label: 'Ответы модели', tokens: assistant });
  if (indexTokens) raw.push({ id: 'code_index', label: 'Индекс кода', tokens: indexTokens });
  for (const [name, tokens] of tools) {
    raw.push({ id: name, label: HISTORY_TOOL_LABELS[name] ?? name, tokens });
  }
  raw.sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label, 'ru'));
  const slices = raw.map((slice) => ({
    ...slice,
    share: total > 0 ? slice.tokens / total : 0,
  }));
  return { incoming, outgoing, total, slices };
}

export type ChatContextEstimateOpts = {
  provider: ProviderId;
  mode: ChatMode;
  workspaceName: string;
  rootPath?: string;
  projectStructure: string;
  activeFile: string | null;
  messages: { role: string; content: string }[];
  draftText?: string;
  attachedFiles?: AttachedFile[];
  openFiles?: OpenFileRef[];
  projectRules?: { path: string; body: string }[];
  ru?: boolean;
  /** Conflict-resolve chat: protocol only, no IDE snapshot. */
  conflictResolve?: boolean;
  /** Explain-diff chat: its own system prompt. Attached diffs still count. */
  explainDiff?: boolean;
  /** Preview attached to the current request. Counted once; not part of message history. */
  codeIndexBlock?: string;
  /** Desktop host snapshot already included in the system prompt. */
  hostEnvironment?: HostEnvironmentPrompt | null;
};

export type ContextBreakdownItem = {
  label: string;
  tokens: number;
};

export type ContextBreakdownSection = {
  id: SystemPromptSectionId | 'messages' | 'draft';
  title: string;
  tokens: number;
  items?: ContextBreakdownItem[];
};

export type ContextBreakdown = {
  total: number;
  sections: ContextBreakdownSection[];
  messages: ChatMessageTokenStats;
};

const SECTION_ORDER: (SystemPromptSectionId | 'messages' | 'draft')[] = [
  'protocol',
  'meta',
  'projectRules',
  'structure',
  'openFiles',
  'attachedFiles',
  'messages',
  'draft',
];

const SECTION_TITLES: Record<SystemPromptSectionId | 'messages' | 'draft', string> = {
  protocol: 'Системный протокол',
  meta: 'Мета',
  projectRules: 'Инструкции проекта',
  structure: 'Структура проекта',
  openFiles: 'Открытые файлы',
  attachedFiles: 'Прикреплённые файлы',
  messages: 'Сообщения чата',
  draft: 'Черновик',
};

export function estimateChatContextBreakdown(opts: ChatContextEstimateOpts): ContextBreakdown {
  const promptOpts = {
    provider: opts.provider,
    mode: opts.mode,
    workspaceName: opts.workspaceName,
    rootPath: opts.rootPath,
    projectStructure: opts.projectStructure,
    activeFile: opts.activeFile,
    attachedFiles: opts.attachedFiles,
    openFiles: opts.openFiles,
    projectRules: opts.projectRules,
    ru: opts.ru,
    conflictResolve: opts.conflictResolve,
    explainDiff: opts.explainDiff,
    hostEnvironment: opts.hostEnvironment,
  };

  const merged = new Map<
    SystemPromptSectionId,
    { title: string; tokens: number; items: ContextBreakdownItem[] }
  >();

  for (const part of buildSystemPromptSections(promptOpts)) {
    const tokens = estimateTokens(part.text);
    const items = (part.items ?? []).map((i) => ({
      label: i.label,
      tokens: estimateTokens(i.text),
    }));
    const prev = merged.get(part.id);
    if (prev) {
      prev.tokens += tokens;
      prev.items.push(...items);
    } else {
      merged.set(part.id, { title: part.title, tokens, items });
    }
  }

  // Always show open/attached slots even when empty (not present in prompt).
  for (const id of ['projectRules', 'openFiles', 'attachedFiles'] as const) {
    if (!merged.has(id)) {
      merged.set(id, { title: SECTION_TITLES[id], tokens: 0, items: [] });
    }
  }

  const draftTrimmed = opts.draftText?.trim() ?? '';
  const history = estimateChatMessageTokenStats(opts.messages, {
    codeIndexBlock: opts.codeIndexBlock,
  });
  const indexTokens = estimateTokens(opts.codeIndexBlock ?? '');
  const draftTokens = draftTrimmed ? estimateTokens(draftTrimmed) : 0;

  // Authoritative system total (counts join separators once).
  const systemTokens = estimateTokens(buildSystemPrompt(promptOpts));

  const sections: ContextBreakdownSection[] = [];
  for (const id of SECTION_ORDER) {
    if (id === 'messages') {
      const items = [
        { label: 'Исходящие', tokens: history.outgoing - indexTokens },
        { label: 'Входящие', tokens: history.incoming },
      ];
      if (indexTokens) items.push({ label: 'Индекс кода', tokens: indexTokens });
      sections.push({
        id,
        title: SECTION_TITLES.messages,
        tokens: history.total,
        items,
      });
      continue;
    }
    if (id === 'draft') {
      sections.push({
        id,
        title: SECTION_TITLES.draft,
        tokens: draftTokens,
      });
      continue;
    }
    const row = merged.get(id);
    if (!row) continue;
    sections.push({
      id,
      title: row.title,
      tokens: row.tokens,
      items: row.items.length ? row.items : undefined,
    });
  }

  return {
    total: systemTokens + history.total + draftTokens,
    sections,
    messages: history,
  };
}

export function estimateChatContextTokens(opts: ChatContextEstimateOpts): number {
  return estimateChatContextBreakdown(opts).total;
}

export type SelectiveContext = {
  /** Open tabs: paths only, bodies are never read or sent. */
  openFiles: OpenFileRef[];
  attachedFiles: AttachedFile[];
  contextItems: ContextItem[];
};

/**
 * Open-tab paths that go to the model as a list (no body read).
 * Path-level filters match prepareContextFile (ignore / generated / gitignore / binary).
 * Mention wins over open-tab: claimed paths are skipped.
 */
export function selectOpenFileRefs(opts: {
  openFiles: { path: string }[];
  openTabPaths: string[];
  claimed?: ReadonlySet<string>;
  gitignore?: GitIgnoreMatcher | null;
}): OpenFileRef[] {
  const tabSet = new Set(opts.openTabPaths);
  const out: OpenFileRef[] = [];
  for (const f of opts.openFiles) {
    if (!tabSet.has(f.path)) continue;
    if (opts.claimed?.has(f.path)) continue;
    if (!isPathSendable(f.path, opts.gitignore)) continue;
    out.push({ path: f.path });
  }
  return out;
}

/**
 * Collect mention file bodies through the context filter
 * (including personal-data redaction in prepareContextFile).
 * Open tabs are listed by path only (see selectOpenFileRefs); their bodies are not read.
 */
export async function collectSelectiveContext(opts: {
  fs: AnyWorkspaceFs;
  openFiles: OpenFile[];
  openTabPaths: string[];
  mentions: ChatMention[];
  ru?: boolean;
  gitignore?: GitIgnoreMatcher | null;
  /** Current plan markdown. Line-range plan badges are sliced from it at send time. */
  planMarkdown?: string;
  /** When set, a compare mention carries unified diffs instead of the file list. */
  explainDiff?: boolean;
}): Promise<SelectiveContext> {
  const ru = opts.ru ?? false;
  const gitignore = opts.gitignore ?? opts.fs.gitignore;
  const contextItems: ContextItem[] = [{ path: '.', kind: 'tree', status: 'ok' }];
  const attachedOut: AttachedFile[] = [];
  const claimed = new Set<string>();

  for (const m of opts.mentions) {
    if (m.kind === 'plan') {
      const raw = planMentionBody(m, opts.planMarkdown ?? '');
      if (!raw.trim()) {
        contextItems.push({
          path: m.path,
          kind: 'plan',
          status: 'ignored',
          note: ru ? 'План пуст' : 'Plan is empty',
        });
        continue;
      }
      const prepared = prepareContextFile('plan.md', raw, { ru, gitignore: null });
      contextItems.push({ path: m.path, kind: 'plan', status: prepared.status, note: prepared.note });
      if (prepared.status !== 'ignored' && prepared.content != null) {
        attachedOut.push({
          path: m.path,
          content: prepared.content,
          startLine: m.startLine,
          endLine: m.endLine,
          status: prepared.status,
          note: prepared.note,
          focus: 'plan',
        });
      }
      continue;
    }
    if (m.kind === 'terminal' || m.kind === 'http') {
      // Текст уже в бейдже, файла нет. Тот же фильтр приватных данных, что у файлов.
      // The badge text is already cut (with a marker), so the file limit must not cut it again.
      const max = m.kind === 'http' ? HTTP_MENTION_MAX_CHARS : TERMINAL_MENTION_MAX_CHARS;
      const prepared = prepareContextFile(m.kind === 'http' ? 'response.txt' : 'terminal.txt', m.text ?? '', {
        ru,
        gitignore: null,
        charLimit: max + 100,
      });
      contextItems.push({ path: m.path, kind: m.kind, status: prepared.status, note: prepared.note });
      if (prepared.status !== 'ignored' && prepared.content != null) {
        attachedOut.push({
          path: m.path,
          content: prepared.content,
          status: prepared.status,
          note: prepared.note,
          focus: m.kind,
        });
      }
      continue;
    }
    if (m.kind === 'diff' || m.kind === 'compare' || m.kind === 'conflict') {
      // Бейдж конфликтов заменяет открытую вкладку того же файла: тело файла в снимок не попадает.
      if (m.kind === 'conflict') claimed.add(m.path);
      try {
        const text = await focusMentionText(m, ru, opts.explainDiff === true);
        if (!text) {
          contextItems.push({
            path: m.kind === 'compare' ? COMPARE_MENTION_PATH : m.path,
            kind: m.kind,
            status: 'ignored',
            note: ru
              ? m.kind === 'compare'
                ? 'Сравнение закрыто'
                : 'Пропущен: diff недоступен'
              : m.kind === 'compare'
                ? 'Compare is closed'
                : 'Skipped: diff unavailable',
          });
          continue;
        }
        const prepared = prepareContextFile('focus.txt', text, { ru, gitignore: null });
        contextItems.push({
          path: m.kind === 'compare' ? COMPARE_MENTION_PATH : m.path,
          kind: m.kind,
          status: prepared.status,
          note: prepared.note,
        });
        if (prepared.status !== 'ignored' && prepared.content != null) {
          attachedOut.push({
            path: m.kind === 'compare' ? COMPARE_MENTION_PATH : m.path,
            content: prepared.content,
            status: prepared.status,
            note: prepared.note,
            focus: m.kind,
          });
        }
      } catch {
        contextItems.push({
          path: m.path,
          kind: m.kind,
          status: 'ignored',
          note: ru ? 'Пропущен: не удалось прочитать' : 'Skipped: unreadable',
        });
      }
      continue;
    }
    try {
      const kind = await opts.fs.entryKind(m.path);
      if (kind === 'directory') {
        contextItems.push({
          path: m.path,
          kind: 'directory',
          status: 'ok',
          note: ru ? 'Папка (без содержимого)' : 'Directory (no body)',
        });
        continue;
      }
      const content =
        m.startLine != null && m.endLine != null
          ? await opts.fs.readFile(m.path, m.startLine, m.endLine)
          : await opts.fs.readFile(m.path);
      const prepared = prepareContextFile(m.path, content, { ru, gitignore });
      contextItems.push({
        path: m.path,
        kind: 'file',
        status: prepared.status,
        note: prepared.note,
      });
      claimed.add(m.path);
      if (prepared.status !== 'ignored' && prepared.content != null) {
        attachedOut.push({
          path: m.path,
          content: prepared.content,
          startLine: m.startLine,
          endLine: m.endLine,
          status: prepared.status,
          note: prepared.note,
        });
      }
    } catch {
      contextItems.push({
        path: m.path,
        kind: 'file',
        status: 'ignored',
        note: ru ? 'Пропущен: не удалось прочитать' : 'Skipped: unreadable',
      });
    }
  }

  const openOut = selectOpenFileRefs({
    openFiles: opts.openFiles,
    openTabPaths: opts.openTabPaths,
    claimed,
    gitignore,
  });

  return { openFiles: openOut, attachedFiles: attachedOut, contextItems };
}

/** Sync prepare for estimate when content is already in memory. */
export function prepareFilesForEstimate(
  files: {
    path: string;
    content: string;
    startLine?: number;
    endLine?: number;
    focus?: 'compare' | 'diff' | 'conflict' | 'terminal' | 'http' | 'plan';
    /** When set, overrides the default file-size cut. HTTP badges are already bounded. */
    charLimit?: number;
  }[],
  opts: { ru?: boolean; gitignore?: GitIgnoreMatcher | null },
): AttachedFile[] {
  const out: AttachedFile[] = [];
  for (const f of files) {
    const prepared = f.focus
      ? prepareContextFile('focus.txt', f.content, {
          ru: opts.ru,
          gitignore: null,
          charLimit: f.charLimit,
        })
      : prepareContextFile(f.path, f.content, { ...opts, charLimit: f.charLimit });
    if (prepared.status === 'ignored' || prepared.content == null) continue;
    out.push({
      path: f.path,
      content: prepared.content,
      startLine: f.startLine,
      endLine: f.endLine,
      status: prepared.status,
      note: prepared.note,
      focus: f.focus,
    });
  }
  return out;
}

/** Apply prepareContextFile and keep only bodies that go to the model. */
export function toAttachedIfSendable(
  path: string,
  raw: string,
  opts: { ru?: boolean; gitignore?: GitIgnoreMatcher | null; startLine?: number; endLine?: number },
): { attached?: AttachedFile; prepared: PrepareContextResult } {
  const prepared = prepareContextFile(path, raw, {
    ru: opts.ru,
    gitignore: opts.gitignore,
  });
  if (prepared.status === 'ignored' || prepared.content == null) {
    return { prepared };
  }
  return {
    prepared,
    attached: {
      path,
      content: prepared.content,
      startLine: opts.startLine,
      endLine: opts.endLine,
      status: prepared.status,
      note: prepared.note,
    },
  };
}
