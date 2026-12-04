/** Virtual editor tab for one saved database connection. Not a file path. */
export const DB_TAB_PREFIX = '__db__:';

export function dbTabId(id: string): string {
  return `${DB_TAB_PREFIX}${id}`;
}

export function isDbTab(path: string | null | undefined): boolean {
  return !!path?.startsWith(DB_TAB_PREFIX);
}

export function dbTabConnectionId(path: string | null | undefined): string | null {
  if (!path?.startsWith(DB_TAB_PREFIX)) return null;
  const id = path.slice(DB_TAB_PREFIX.length);
  return id || null;
}

/** Virtual editor tab with the DDL text of one table. Not a file path. */
export const DB_DDL_PREFIX = '__dbddl__:';

export type DdlTabRef = {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
};

export function ddlTabId(ref: DdlTabRef): string {
  const part = (value: string) => encodeURIComponent(value);
  return `${DB_DDL_PREFIX}${part(ref.connectionId)}/${part(ref.database)}/${part(ref.schema)}/${part(ref.table)}`;
}

export function isDdlTab(path: string | null | undefined): boolean {
  return !!path?.startsWith(DB_DDL_PREFIX);
}

export function ddlTabRef(path: string | null | undefined): DdlTabRef | null {
  if (!path?.startsWith(DB_DDL_PREFIX)) return null;
  const parts = path.slice(DB_DDL_PREFIX.length).split('/');
  if (parts.length !== 4) return null;
  try {
    const [connectionId, database, schema, table] = parts.map((part) => decodeURIComponent(part));
    if (!connectionId || !table) return null;
    return { connectionId, database, schema, table };
  } catch {
    return null;
  }
}
