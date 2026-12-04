import type { DatabaseNode, SchemaNode } from './types';

/** Keep databases, schemas, tables and views whose name contains `query`, plus ancestors of a match.
 *  A matching database or schema keeps all of its children. */
export function filterSchemaDatabases(databases: DatabaseNode[], query: string): DatabaseNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return databases;
  const hit = (name: string) => name.toLowerCase().includes(q);
  const out: DatabaseNode[] = [];
  for (const db of databases) {
    const dbHit = hit(db.name);
    const schemas: SchemaNode[] = [];
    for (const schema of db.schemas) {
      const schemaHit = dbHit || hit(schema.name);
      const tables = schemaHit ? schema.tables : schema.tables.filter((table) => hit(table));
      const views = schemaHit ? schema.views : schema.views.filter((view) => hit(view));
      if (!schemaHit && !tables.length && !views.length) continue;
      schemas.push({ ...schema, tables, views });
    }
    if (!dbHit && !schemas.length) continue;
    out.push({ ...db, schemas });
  }
  return out;
}
