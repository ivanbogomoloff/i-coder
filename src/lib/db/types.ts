export type DbEngine = 'postgresql' | 'mariadb';

export type DbConfig = {
  engine: DbEngine;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: boolean;
};

export type DbConnection = DbConfig & {
  id: string;
  name: string;
};

export type SchemaNode = {
  name: string;
  tables: string[];
  views: string[];
};

export type DatabaseNode = {
  name: string;
  error: string | null;
  schemas: SchemaNode[];
};

export type IntrospectResult = {
  databases: DatabaseNode[];
  truncated: boolean;
};

export type ColumnInfo = {
  name: string;
  dataType: string;
  nullable: boolean;
  generated: boolean;
};

export type TablePage = {
  columns: ColumnInfo[];
  pk: string[];
  rows: (string | null)[][];
  hasNext: boolean;
  pageSize: number;
};

export type CellChange = {
  column: string;
  null: boolean;
  text: string;
};

export type UpdateChange = {
  pk: CellChange[];
  sets: CellChange[];
};

export type ApplyResult = {
  inserted: number;
  updated: number;
  deleted: number;
};

export type ExecResult = {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  affected: number | null;
};
