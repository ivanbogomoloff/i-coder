import { writable } from 'svelte/store';
import { showTab } from '../fs/editor';
import { ddlTabId, type DdlTabRef } from './tab';
import type { DbEngine } from './types';

export type DdlDoc = {
  table: string;
  sql: string;
  engine: DbEngine;
};

export const ddlDocs = writable<Record<string, DdlDoc>>({});

/** Remember the DDL text and focus its editor tab. Repeating the same table refreshes the text. */
export function openDdlTab(ref: DdlTabRef, doc: DdlDoc) {
  const id = ddlTabId(ref);
  ddlDocs.update((cur) => ({
    ...cur,
    [id]: { ...doc, table: doc.table || ref.table },
  }));
  showTab(id);
}
