import { get, writable } from 'svelte/store';
import { getWorkspace } from '../fs/store';
import { openFiles, showTab } from '../fs/editor';
import { blobText, headOid } from './repo';
import { diffTabId } from './diff-id';

export type DiffDocument = {
  id: string;
  title: string;
  path: string;
  before: string;
  after: string;
  /** Левая сторона: oid родителя или HEAD. Пусто, если файла ещё не было. */
  leftOid: string;
  /** Правая сторона: oid коммита или `work` для рабочей копии. */
  rightOid: string;
  /** Первая строка сообщения коммита. В шапке, не в названии вкладки. */
  message?: string;
  loading?: boolean;
  error?: string;
};

export const diffTabs = writable<Record<string, DiffDocument>>({});

export function diffTabTitle(id: string): string {
  return get(diffTabs)[id]?.title ?? 'Diff';
}

export function diffDocument(id: string): DiffDocument | null {
  return get(diffTabs)[id] ?? null;
}

export function clearDiffTabs() {
  diffTabs.set({});
}

export function dropDiffTab(id: string) {
  diffTabs.update((cur) => {
    if (!cur[id]) return cur;
    const next = { ...cur };
    delete next[id];
    return next;
  });
}

function looksBinary(text: string): boolean {
  return text.includes('\0');
}

function baseName(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(i + 1) : path;
}

function writeDoc(
  path: string,
  key: string,
  title: string,
  sides: { leftOid: string; rightOid: string },
  patch: Pick<DiffDocument, 'before' | 'after' | 'loading' | 'error' | 'message'>,
) {
  const id = diffTabId(path, key);
  const doc: DiffDocument = {
    id,
    title,
    path,
    leftOid: sides.leftOid,
    rightOid: sides.rightOid,
    message: patch.message,
    before: patch.before,
    after: patch.after,
    loading: patch.loading,
    error: patch.error,
  };
  diffTabs.update((cur) => ({ ...cur, [id]: doc }));
  showTab(id);
  return id;
}

function failDoc(
  path: string,
  key: string,
  title: string,
  sides: { leftOid: string; rightOid: string },
  commitMessage: string | undefined,
  error: unknown,
) {
  const message = error instanceof Error ? error.message : String(error);
  const id = diffTabId(path, key);
  if (get(diffTabs)[id]?.loading) {
    writeDoc(path, key, title, sides, { before: '', after: '', error: message, message: commitMessage });
  }
}

async function publishLoaded(
  path: string,
  key: string,
  title: string,
  sides: { leftOid: string; rightOid: string },
  commitMessage: string | undefined,
  load: () => Promise<{ before: string; after: string }>,
) {
  writeDoc(path, key, title, sides, { before: '', after: '', loading: true, message: commitMessage });
  try {
    const { before, after } = await load();
    if (looksBinary(before) || looksBinary(after)) {
      throw new Error('Бинарный файл');
    }
    writeDoc(path, key, title, sides, { before, after, message: commitMessage });
  } catch (error) {
    failDoc(path, key, title, sides, commitMessage, error);
    throw error;
  }
}

/** Agent turn diff. Left is the file before the turn, right is the text the agent wrote. */
export function openAgentDiff(path: string, turnId: string, before: string, after: string): void {
  const title = `${baseName(path)} (diff)`;
  writeDoc(path, `agent:${turnId}`, title, { leftOid: '', rightOid: 'agent' }, { before, after });
}

export async function openWorktreeDiff(path: string): Promise<void> {
  const fs = getWorkspace();
  if (!fs) throw new Error('Проект не открыт');
  const oid = await headOid();
  const title = `${baseName(path)} (diff)`;
  await publishLoaded(path, 'work', title, { leftOid: oid, rightOid: 'work' }, undefined, async () => {
    const before = await blobText(oid, path);
    const open = get(openFiles).find((file) => file.path === path);
    const after = open ? open.content : await fs.readFile(path);
    return { before, after };
  });
}

export async function openCommitDiff(path: string, oid: string, parent: string | null, message = ''): Promise<void> {
  const title = `${baseName(path)} @ ${oid.slice(0, 7)}`;
  const subject = message.split('\n')[0]?.trim() ?? '';
  await publishLoaded(
    path,
    oid,
    title,
    { leftOid: parent ?? '', rightOid: oid },
    subject || undefined,
    async () => {
    const before = parent ? await blobText(parent, path) : '';
    const after = await blobText(oid, path);
    return { before, after };
  });
}
