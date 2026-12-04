import { describe, expect, it } from 'vitest';
import { fileVarDefinition, placeholderAt } from './var-goto';

const doc = `@host = {{baseUrl}}
GET {{host}}/users
`;

describe('http variable jump targets', () => {
  it('finds the placeholder under the cursor', () => {
    const at = doc.indexOf('{{host}}') + 3;
    expect(placeholderAt(doc, at)).toMatchObject({ name: 'host' });
    expect(placeholderAt(doc, doc.indexOf('{{baseUrl}}'))?.name).toBe('baseUrl');
  });

  it('jumps to the last @name at or above the placeholder', () => {
    const hit = placeholderAt(doc, doc.indexOf('{{host}}') + 2);
    const def = fileVarDefinition(doc, hit!.from, hit!.name);
    expect(def && doc.slice(def.from, def.to)).toBe('@host');
    expect(fileVarDefinition(doc, doc.indexOf('{{baseUrl}}') + 2, 'baseUrl')).toBeNull();
  });

  it('does not use an assignment that appears below the cursor', () => {
    const later = 'GET {{host}}/x\n@host = http://localhost\n';
    expect(fileVarDefinition(later, later.indexOf('{{host}}'), 'host')).toBeNull();
  });
});
