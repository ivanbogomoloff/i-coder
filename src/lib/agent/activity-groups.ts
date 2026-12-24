import { tr } from '../i18n';
import { activityActionTime } from '../chat/activity-bubble';
import type { AnswerDisplayItem } from './answer-display';
import type { DisplaySegment } from './display-segments';

export type ActivityKind = 'switch' | 'explore' | 'edit' | 'browser' | 'terminal';

const SWITCH_ACTIONS = new Set(['switch_mode']);

const EXPLORE_ACTIONS = new Set([
  'read_file',
  'search_code',
  'list_directory',
  'list_dir',
  'http_request',
  'db',
  'web_search',
  'fetch_page_text',
  'use_mcp_tool',
]);

const TERMINAL_ACTIONS = new Set(['run_command', 'poll_command']);

const BROWSER_ACTIONS = new Set([
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_key',
  'browser_scroll',
]);

const EDIT_ACTIONS = new Set([
  'create_file',
  'edit_file',
  'edit_script',
  'write_file',
  'apply_patch',
  'delete_file',
  'delete_directory',
  'rename_file',
]);

const STATUS_VERB_KEYS: Record<string, string> = {
  read_file: 'chat.activity.verb.readFile',
  http_request: 'chat.activity.verb.httpRequest',
  db: 'chat.activity.verb.db',
  search_code: 'chat.activity.verb.searchCode',
  web_search: 'chat.activity.verb.webSearch',
  fetch_page_text: 'chat.activity.verb.fetchPage',
  use_mcp_tool: 'chat.activity.verb.mcp',
  list_directory: 'chat.activity.verb.listDirectory',
  list_dir: 'chat.activity.verb.listDirectory',
  create_file: 'chat.activity.verb.createFile',
  edit_file: 'chat.activity.verb.editFile',
  edit_script: 'chat.activity.verb.editScript',
  write_file: 'chat.activity.verb.writeFile',
  apply_patch: 'chat.activity.verb.editFile',
  delete_file: 'chat.activity.verb.deleteFile',
  delete_directory: 'chat.activity.verb.deleteDirectory',
  rename_file: 'chat.activity.verb.renameFile',
  run_command: 'chat.activity.verb.runCommand',
  poll_command: 'chat.activity.verb.runCommand',
  browser_navigate: 'chat.activity.verb.browserNavigate',
  browser_snapshot: 'chat.activity.verb.browserSnapshot',
  browser_click: 'chat.activity.verb.browserClick',
  browser_type: 'chat.activity.verb.browserType',
  browser_key: 'chat.activity.verb.browserKey',
  browser_scroll: 'chat.activity.verb.browserScroll',
};

export type ActivityBlock = {
  key: string;
  seg?: Extract<DisplaySegment, { kind: 'action' }>;
  result?: Extract<AnswerDisplayItem, { kind: 'action' }>['result'];
  /** When the tool ran, or when the assistant emitted the action if there is no result yet. */
  at?: number;
};

export type ActivityGroup = {
  kind: ActivityKind;
  label: string;
  blocks: ActivityBlock[];
};

/**
 * Action used to draw a block. Tool-only results (no matching XML tag in the
 * assistant reply) still get a synthetic action so the history row can render.
 */
export function activityBlockAction(
  block: ActivityBlock,
): Extract<DisplaySegment, { kind: 'action' }> | undefined {
  if (block.seg) return block.seg;
  const name = block.result?.toolName?.trim();
  if (!name || name === 'poll_command' || name === 'browser_snapshot') return undefined;
  return {
    kind: 'action',
    name,
    path: block.result?.toolPath,
    attrs: '',
    body: '',
    selfClosing: true,
  };
}

/** Display-only classification. Stage tags are not an activity. */
export function activityKind(name: string): ActivityKind | null {
  if (SWITCH_ACTIONS.has(name)) return 'switch';
  if (EXPLORE_ACTIONS.has(name)) return 'explore';
  if (EDIT_ACTIONS.has(name)) return 'edit';
  if (TERMINAL_ACTIONS.has(name)) return 'terminal';
  if (BROWSER_ACTIONS.has(name)) return 'browser';
  return null;
}

const ACTIVITY_LABEL_KEYS: Record<ActivityKind, string> = {
  switch: 'chat.activity.group.switch',
  explore: 'chat.activity.group.explore',
  edit: 'chat.activity.group.edit',
  browser: 'chat.activity.group.browser',
  terminal: 'chat.activity.group.terminal',
};

export function activityGroupLabel(kind: ActivityKind): string {
  return tr(ACTIVITY_LABEL_KEYS[kind]);
}

/** Display-only: the card has research actions and no edits. */
export function isExploreOnlyActivity(groups: ActivityGroup[]): boolean {
  return groups.length > 0 && groups.every((group) => group.kind === 'explore');
}

/** Flat label for a mode switch. Path is the display name (`код`, `терминал`, `браузер`). */
export function switchModeStatus(path?: string): string {
  const mode = path?.trim();
  return mode ? tr('chat.activity.switchTo', { mode }) : tr('chat.activity.switchMode');
}

export type ModeSwitchCounts = {
  total: number;
  code: number;
  terminal: number;
  browser: number;
};

/** How many `<switch_mode>` tags are in already parsed segments, including refused ones. */
export function countModeSwitches(segments: DisplaySegment[]): ModeSwitchCounts {
  const counts: ModeSwitchCounts = { total: 0, code: 0, terminal: 0, browser: 0 };
  for (const seg of segments) {
    if (seg.kind !== 'action' || seg.name !== 'switch_mode') continue;
    counts.total += 1;
    if (seg.path === tr('chat.mode.short.code')) counts.code += 1;
    else if (seg.path === tr('chat.mode.short.terminal')) counts.terminal += 1;
    else if (seg.path === tr('chat.mode.short.browser')) counts.browser += 1;
  }
  return counts;
}

/** Non-zero buckets, in code / terminal / browser order. */
export function modeSwitchParts(counts: ModeSwitchCounts): { label: string; count: number }[] {
  return [
    { label: tr('chat.mode.short.code'), count: counts.code },
    { label: tr('chat.mode.short.terminal'), count: counts.terminal },
    { label: tr('chat.mode.short.browser'), count: counts.browser },
  ].filter((part) => part.count > 0);
}

/** One-line present-tense status. Null for stage tags and unknown actions. */
export function activityStatusLine(name: string, path?: string): string | null {
  if (name === 'switch_mode') return switchModeStatus(path);
  const key = STATUS_VERB_KEYS[name];
  if (!key) return null;
  const verb = tr(key);
  const p = path?.trim();
  return p ? `${verb} ${p}` : verb;
}

export function latestActivityStatus(
  actions: { name: string; path?: string }[],
): string | null {
  for (let i = actions.length - 1; i >= 0; i--) {
    const line = activityStatusLine(actions[i].name, actions[i].path);
    if (line) return line;
  }
  return null;
}

/**
 * Bucket actions into groups, in encounter order inside each.
 * `start_stage` / `complete_stage` and other non-activity items are dropped.
 */
export function buildActivityGroups(items: AnswerDisplayItem[]): ActivityGroup[] {
  const buckets: Record<ActivityKind, ActivityBlock[]> = {
    switch: [],
    explore: [],
    edit: [],
    browser: [],
    terminal: [],
  };

  for (const item of items) {
    if (item.kind === 'action') {
      if (item.seg.name === 'browser_snapshot') continue;
      const kind = activityKind(item.seg.name);
      if (!kind) continue;
      const block: ActivityBlock = {
        key: item.key,
        seg: item.seg,
        result: item.result,
        at: activityActionTime(item.result?.createdAt, item.createdAt),
      };
      buckets[kind].push(block);
      continue;
    }
    if (item.kind === 'tool') {
      const name = item.message.toolName ?? '';
      if (name === 'browser_snapshot') continue;
      const kind = activityKind(name);
      if (!kind) continue;
      const block: ActivityBlock = {
        key: item.key,
        result: item.message,
        at: activityActionTime(item.message.createdAt, undefined),
      };
      buckets[kind].push(block);
    }
  }

  const order: ActivityKind[] = ['switch', 'explore', 'browser', 'edit', 'terminal'];
  return order
    .filter((kind) => buckets[kind].length > 0)
    .map((kind) => ({ kind, label: activityGroupLabel(kind), blocks: buckets[kind] }));
}
