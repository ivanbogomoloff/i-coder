import { describe, expect, it } from 'vitest';
import { dbTabConnectionId, dbTabId, ddlTabId, ddlTabRef, isDbTab, isDdlTab } from './tab';

describe('db tabs', () => {
  it('round-trips a connection id', () => {
    const id = '6f0c2a1e-1b2c-4d5e-8f90-aabbccddeeff';
    const tab = dbTabId(id);
    expect(isDbTab(tab)).toBe(true);
    expect(dbTabConnectionId(tab)).toBe(id);
  });

  it('rejects file paths', () => {
    expect(isDbTab('src/db.ts')).toBe(false);
    expect(dbTabConnectionId('src/db.ts')).toBeNull();
    expect(dbTabConnectionId('__db__:')).toBeNull();
  });

  it('round-trips a DDL tab with an empty schema and reserved characters', () => {
    const ref = { connectionId: 'abc', database: 'app/db', schema: '', table: 'a b' };
    const tab = ddlTabId(ref);
    expect(isDdlTab(tab)).toBe(true);
    expect(isDbTab(tab)).toBe(false);
    expect(ddlTabRef(tab)).toEqual(ref);
  });
});
