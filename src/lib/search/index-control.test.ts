import { get } from 'svelte/store';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  beginSearchIndexJob,
  countIndexed,
  endSearchIndexJob,
  isSearchIndexingPaused,
  pauseSearchIndexing,
  resetSearchIndexControl,
  resumeSearchIndexing,
  searchIndexStatus,
  toggleSearchIndexing,
  waitIfPaused,
} from './index-control';

/** Lets pending promise callbacks run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('index-control', () => {
  beforeEach(() => {
    resetSearchIndexControl();
  });

  it('does not block when nothing is paused', async () => {
    let passed = false;
    await waitIfPaused().then(() => {
      passed = true;
    });
    expect(passed).toBe(true);
  });

  it('moves through running, paused, running and done', () => {
    const job = beginSearchIndexJob();
    expect(get(searchIndexStatus).phase).toBe('running');

    pauseSearchIndexing();
    expect(get(searchIndexStatus).phase).toBe('paused');
    expect(isSearchIndexingPaused()).toBe(true);

    resumeSearchIndexing();
    expect(get(searchIndexStatus).phase).toBe('running');

    endSearchIndexJob(job);
    expect(get(searchIndexStatus).phase).toBe('done');
  });

  it('pause is a no-op when no walk is running', () => {
    pauseSearchIndexing();
    expect(get(searchIndexStatus).phase).toBe('idle');
    expect(isSearchIndexingPaused()).toBe(false);
  });

  it('blocks waitIfPaused until resume', async () => {
    const job = beginSearchIndexJob();
    pauseSearchIndexing();

    let passed = false;
    const pending = waitIfPaused().then(() => {
      passed = true;
    });
    await flush();
    expect(passed).toBe(false);

    resumeSearchIndexing();
    await pending;
    expect(passed).toBe(true);
    endSearchIndexJob(job);
  });

  it('toggle switches between pause and resume', () => {
    const job = beginSearchIndexJob();
    toggleSearchIndexing();
    expect(get(searchIndexStatus).phase).toBe('paused');
    toggleSearchIndexing();
    expect(get(searchIndexStatus).phase).toBe('running');
    endSearchIndexJob(job);
  });

  it('counts indexed files for the current run', () => {
    const job = beginSearchIndexJob();
    countIndexed();
    countIndexed();
    expect(get(searchIndexStatus).indexed).toBe(2);
    endSearchIndexJob(job);
  });

  it('stays running until every overlapping job ends', () => {
    const first = beginSearchIndexJob();
    const second = beginSearchIndexJob();
    endSearchIndexJob(first);
    expect(get(searchIndexStatus).phase).toBe('running');
    endSearchIndexJob(second);
    expect(get(searchIndexStatus).phase).toBe('done');
  });

  it('reset clears pause, releases waiters and ignores jobs from the old run', async () => {
    const stale = beginSearchIndexJob();
    pauseSearchIndexing();

    let released = false;
    const pending = waitIfPaused().then(() => {
      released = true;
    });

    resetSearchIndexControl();
    await pending;
    expect(released).toBe(true);
    expect(isSearchIndexingPaused()).toBe(false);
    expect(get(searchIndexStatus).phase).toBe('idle');

    const fresh = beginSearchIndexJob();
    endSearchIndexJob(stale);
    expect(get(searchIndexStatus).phase).toBe('running');
    endSearchIndexJob(fresh);
    expect(get(searchIndexStatus).phase).toBe('done');
  });
});
