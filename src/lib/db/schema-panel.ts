import { writable } from 'svelte/store';
import type { DatabaseNode, IntrospectResult } from './types';

export type DbSchemaTable = {
  database: string;
  schema: string;
  table: string;
  relation?: 'table' | 'view';
};

export type DbSchemaPanel = {
  connectionId: string;
  tree: IntrospectResult | null;
  treeError: string;
  treeBusy: boolean;
  schemaFilterOpen: boolean;
  schemaFilter: string;
  expanded: Record<string, boolean>;
  activeKey: string | null;
  toggleSchemaFilter: () => void;
  setSchemaFilter: (value: string) => void;
  refreshTree: () => void;
  toggleExpanded: (key: string) => void;
  selectTable: (item: DbSchemaTable) => void;
  openTableMenu: (event: MouseEvent, item: DbSchemaTable) => void;
  openDatabaseMenu: (event: MouseEvent, name: string) => void;
  openSchemaMenu: (event: MouseEvent, database: string, name: string) => void;
  openSchemaBgMenu: (event: MouseEvent) => void;
  schemaLabel: (db: DatabaseNode, schema: string) => string;
};

/** Schema UI owned by each mounted DatabaseView tab. */
export const dbSchemaPanels = writable<Record<string, DbSchemaPanel>>({});

export const dbSidebarOpen = writable(false);

export function publishDbSchemaPanel(panel: DbSchemaPanel): void {
  dbSchemaPanels.update((map) => ({ ...map, [panel.connectionId]: panel }));
}

export function unpublishDbSchemaPanel(connectionId: string): void {
  dbSchemaPanels.update((map) => {
    if (!(connectionId in map)) return map;
    const next = { ...map };
    delete next[connectionId];
    return next;
  });
}
