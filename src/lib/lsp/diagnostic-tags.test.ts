import { describe, expect, it } from 'vitest';
import { diagnosticMarkClass } from './diagnostic-tags';

describe('diagnosticMarkClass', () => {
  it('marks a diagnostic the server tagged unnecessary', () => {
    expect(diagnosticMarkClass([1])).toBe('cm-lint-unnecessary');
    expect(diagnosticMarkClass([2, 1])).toBe('cm-lint-unnecessary');
  });

  it('leaves other diagnostics unmarked', () => {
    expect(diagnosticMarkClass(undefined)).toBeUndefined();
    expect(diagnosticMarkClass([])).toBeUndefined();
    expect(diagnosticMarkClass([2])).toBeUndefined();
  });
});
