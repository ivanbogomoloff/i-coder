import { invoke } from '@tauri-apps/api/core';
import type { DbConfig, DbConnection } from './types';
import type { ApplyResult, CellChange, ExecResult, IntrospectResult, TablePage, UpdateChange } from './types';

export function dbConfigOf(conn: Pick<DbConnection, 'engine' | 'host' | 'port' | 'user' | 'password' | 'database' | 'ssl'>): DbConfig {
  return {
    engine: conn.engine,
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    ssl: conn.ssl,
  };
}

export function dbTest(config: DbConfig): Promise<void> {
  return invoke('db_test', { config });
}

export function dbIntrospect(config: DbConfig): Promise<IntrospectResult> {
  return invoke('db_introspect', { config });
}

export function dbTablePage(
  id: string,
  config: DbConfig,
  database: string,
  schema: string,
  table: string,
  offset: number,
  filter = '',
  sortColumn = '',
  sortDir: 'asc' | 'desc' | '' = '',
): Promise<TablePage> {
  return invoke('db_table_page', {
    id,
    config,
    database,
    schema,
    table,
    offset,
    filter,
    sortColumn,
    sortDir,
  });
}

export function dbApplyChanges(
  id: string,
  config: DbConfig,
  database: string,
  schema: string,
  table: string,
  changes: { inserts: CellChange[][]; updates: UpdateChange[]; deletes: CellChange[][] },
): Promise<ApplyResult> {
  return invoke('db_apply_changes', {
    request: { id, config, database, schema, table, ...changes },
  });
}

export function dbExec(id: string, config: DbConfig, database: string, sql: string): Promise<ExecResult> {
  return invoke('db_exec', { id, config, database, sql });
}

export function dbClose(id: string): Promise<void> {
  return invoke('db_close', { id });
}
