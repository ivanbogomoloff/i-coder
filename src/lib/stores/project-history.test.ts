import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Writable } from 'svelte/store';

vi.mock('../fs/store', async () => {
  const { writable } = await import('svelte/store');
  return { fsReady: writable(false), workspaceBusy: writable<string | null>(null) };
});

vi.mock('../embedding/service', () => ({
  onProjectOpened: vi.fn(async () => {}),
}));

vi.mock('../fs/idb', () => ({
  loadProjectMessages: vi.fn(async () => null),
  loadProjectModelRequest: vi.fn(async () => null),
  saveProjectMessages: vi.fn(async () => {}),
  saveProjectModelRequest: vi.fn(async () => {}),
  loadHandleValue: vi.fn(async () => null),
  saveHandleValue: vi.fn(async () => {}),
}));

vi.mock('../search/exclude-prefs', () => ({
  loadSearchExcludePrefs: vi.fn(async () => {}),
  resetSearchExcludePrefs: vi.fn(),
}));

vi.mock('../search/rules', () => ({
  loadSearchRules: vi.fn(async () => ({ enabled: true, text: '', customized: false })),
  resetSearchRules: vi.fn(),
}));

vi.mock('../php/prefs', () => ({
  loadFrameworkPrefs: vi.fn(async () => ({ symfony: false, laravel: false })),
  resetFrameworkPrefs: vi.fn(),
}));

vi.mock('../automation/prefs', () => ({
  loadAutomationPrefs: vi.fn(async () => {}),
  resetAutomationPrefs: vi.fn(),
}));

vi.mock('../db/connections', () => ({
  loadDbConnections: vi.fn(async () => {}),
  resetDbConnections: vi.fn(),
}));

import { activateProjectHistory, deactivateProjectHistory } from './project-history';
import * as fsStore from '../fs/store';
import * as embedding from '../embedding/service';

const fsReady = fsStore.fsReady as Writable<boolean>;
const workspaceBusy = fsStore.workspaceBusy as Writable<string | null>;
const onProjectOpened = vi.mocked(embedding.onProjectOpened);

async function flush() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('embedding start gate on project open', () => {
  beforeEach(() => {
    deactivateProjectHistory();
    fsReady.set(false);
    workspaceBusy.set(null);
    onProjectOpened.mockClear();
  });

  it('does not start embedding while the open overlay is shown, even if the workspace is ready', async () => {
    fsReady.set(true);
    workspaceBusy.set('Открытие проекта…');
    await activateProjectHistory('local:busy');
    await flush();
    expect(onProjectOpened).not.toHaveBeenCalled();

    workspaceBusy.set(null);
    await flush();
    expect(onProjectOpened).toHaveBeenCalledWith('local:busy');
    expect(onProjectOpened).toHaveBeenCalledTimes(1);
  });

  it('waits for fsReady even when the overlay is already gone', async () => {
    await activateProjectHistory('local:notready');
    await flush();
    expect(onProjectOpened).not.toHaveBeenCalled();

    fsReady.set(true);
    await flush();
    expect(onProjectOpened).toHaveBeenCalledWith('local:notready');
  });

  it('starts at most once per activation and skips a project that was replaced meanwhile', async () => {
    workspaceBusy.set('Открытие проекта…');
    await activateProjectHistory('local:first');
    await flush();
    await activateProjectHistory('local:second');
    fsReady.set(true);
    workspaceBusy.set(null);
    await flush();
    expect(onProjectOpened).toHaveBeenCalledTimes(1);
    expect(onProjectOpened).toHaveBeenCalledWith('local:second');
  });
});
