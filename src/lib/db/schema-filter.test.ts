import { describe, expect, it } from 'vitest';
import { filterSchemaDatabases } from './schema-filter';
import type { DatabaseNode } from './types';

const tree: DatabaseNode[] = [
  {
    name: 'app',
    error: null,
    schemas: [
      { name: 'public', tables: ['users', 'cart_items'], views: ['active_users'] },
      { name: 'audit', tables: ['events'], views: [] },
    ],
  },
  {
    name: 'shop',
    error: null,
    schemas: [{ name: '', tables: ['orders', 'items'], views: [] }],
  },
];

describe('schema filter', () => {
  it('returns the tree when the query is empty', () => {
    expect(filterSchemaDatabases(tree, '  ')).toBe(tree);
  });

  it('keeps a matching table and its ancestors', () => {
    expect(filterSchemaDatabases(tree, 'cart')).toEqual([
      {
        name: 'app',
        error: null,
        schemas: [{ name: 'public', tables: ['cart_items'], views: [] }],
      },
    ]);
  });

  it('keeps a matching view and its ancestors', () => {
    expect(filterSchemaDatabases(tree, 'active')).toEqual([
      {
        name: 'app',
        error: null,
        schemas: [{ name: 'public', tables: [], views: ['active_users'] }],
      },
    ]);
  });

  it('keeps every table of a matching schema or database', () => {
    expect(filterSchemaDatabases(tree, 'public')[0]?.schemas).toEqual([
      { name: 'public', tables: ['users', 'cart_items'], views: ['active_users'] },
    ]);
    expect(filterSchemaDatabases(tree, 'app')).toEqual([tree[0]]);
  });

  it('filters tables under an unnamed schema', () => {
    expect(filterSchemaDatabases(tree, 'ord')).toEqual([
      {
        name: 'shop',
        error: null,
        schemas: [{ name: '', tables: ['orders'], views: [] }],
      },
    ]);
  });
});
