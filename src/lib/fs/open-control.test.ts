import { describe, expect, it, beforeEach } from 'vitest';
import {
  ProjectOpenCancelled,
  beginProjectOpen,
  cancelOpenEpoch,
  checkpoint,
  endProjectOpen,
  isProjectOpenCancelled,
  resetOpenEpochForTests,
} from './open-control';

describe('project open epoch', () => {
  beforeEach(() => {
    resetOpenEpochForTests();
  });

  it('lets the open that started continue', () => {
    const token = beginProjectOpen();
    expect(() => checkpoint(token)).not.toThrow();
    endProjectOpen(token);
  });

  it('stops an open after cancel', () => {
    const token = beginProjectOpen();
    cancelOpenEpoch();
    expect(() => checkpoint(token)).toThrow(ProjectOpenCancelled);
    expect(isProjectOpenCancelled(new ProjectOpenCancelled())).toBe(true);
  });

  it('shares one epoch across nested opens', () => {
    const outer = beginProjectOpen();
    const inner = beginProjectOpen();
    expect(inner).toBe(outer);
    endProjectOpen(inner);
    expect(() => checkpoint(outer)).not.toThrow();
    endProjectOpen(outer);
  });

  it('does not let a cancelled open finish over a newer one', () => {
    const old = beginProjectOpen();
    cancelOpenEpoch();
    endProjectOpen(old);
    const next = beginProjectOpen();
    expect(next).not.toBe(old);
    expect(() => checkpoint(old)).toThrow(ProjectOpenCancelled);
    expect(() => checkpoint(next)).not.toThrow();
    endProjectOpen(old);
    expect(() => checkpoint(next)).not.toThrow();
    endProjectOpen(next);
  });
});
