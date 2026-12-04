import { showTab } from '../fs/editor';
import { tr } from '../i18n';
import { rowsToCsv } from './csv';
import { dbTabId } from './tab';
import type { ExecResult } from './types';

export type DbQueryRequest = {
  database: string;
  sql: string;
};

type Runner = (request: DbQueryRequest) => Promise<ExecResult>;
type Presenter = (request: DbQueryRequest) => void;

const runners = new Map<string, Runner>();
const runnerWaiting = new Map<string, Array<() => void>>();
const presenters = new Map<string, Presenter>();
const presenterWaiting = new Map<string, Array<() => void>>();

function registerSlot<T>(
  slots: Map<string, T>,
  waiting: Map<string, Array<() => void>>,
  connectionId: string,
  value: T,
): () => void {
  slots.set(connectionId, value);
  const queued = waiting.get(connectionId);
  if (queued) {
    waiting.delete(connectionId);
    for (const wake of queued) wake();
  }
  return () => {
    if (slots.get(connectionId) === value) slots.delete(connectionId);
  };
}

function waitForSlot<T>(
  slots: Map<string, T>,
  waiting: Map<string, Array<() => void>>,
  connectionId: string,
  timeoutMs: number,
): Promise<T> {
  const existing = slots.get(connectionId);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    let wake: () => void = () => undefined;
    const timer = setTimeout(() => {
      const left = (waiting.get(connectionId) ?? []).filter((item) => item !== wake);
      if (left.length) waiting.set(connectionId, left);
      else waiting.delete(connectionId);
      reject(new Error(tr('modules.db.tabNotOpened')));
    }, timeoutMs);
    wake = () => {
      clearTimeout(timer);
      const value = slots.get(connectionId);
      if (value) resolve(value);
      else reject(new Error(tr('modules.db.tabNotOpened')));
    };
    const queue = waiting.get(connectionId) ?? [];
    queue.push(wake);
    waiting.set(connectionId, queue);
  });
}

/** DatabaseView registers while its connection tab is mounted. */
export function registerDbRunner(connectionId: string, runner: Runner): () => void {
  return registerSlot(runners, runnerWaiting, connectionId, runner);
}

/** Shows SQL in the connection editor without running it. */
export function registerDbPresenter(connectionId: string, presenter: Presenter): () => void {
  return registerSlot(presenters, presenterWaiting, connectionId, presenter);
}

function waitForRunner(connectionId: string, timeoutMs: number): Promise<Runner> {
  return waitForSlot(runners, runnerWaiting, connectionId, timeoutMs);
}

const MODEL_RESULT_CAP = 32_000;

/** Semicolon table the database prompt tells the model to expect. */
export function formatDbResultForModel(result: ExecResult): string {
  const header = result.columns;
  const body = result.rows.map((row) => row.map((cell) => cell ?? ''));
  const lines = [
    `columns: ${header.join(';')}`,
    `rows: ${result.rows.length}`,
    `truncated: ${result.truncated}`,
    `affected: ${result.affected == null ? 'null' : String(result.affected)}`,
  ];
  if (header.length) lines.push(rowsToCsv(header, body));
  let text = lines.join('\n');
  if (text.length > MODEL_RESULT_CAP) text = `${text.slice(0, MODEL_RESULT_CAP)}\n… обрезано`;
  return text;
}

/** Open the connection tab, run the statement in its SQL editor, and format the result. */
export async function executeSessionDbQuery(opts: {
  connectionId: string;
  database: string;
  sql: string;
}): Promise<string> {
  showTab(dbTabId(opts.connectionId));
  try {
    const runner = await waitForRunner(opts.connectionId, 4000);
    const result = await runner({ database: opts.database, sql: opts.sql });
    return formatDbResultForModel(result);
  } catch (e) {
    return `Error (db): ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Open the connection tab and put `sql` in the editor. Does not run it. */
export async function openSessionDbQuery(opts: {
  connectionId: string;
  database: string;
  sql: string;
}): Promise<void> {
  showTab(dbTabId(opts.connectionId));
  const present = await waitForSlot(presenters, presenterWaiting, opts.connectionId, 4000);
  present({ database: opts.database, sql: opts.sql });
}
