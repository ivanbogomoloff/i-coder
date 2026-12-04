import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

vi.mock('./project-history', () => ({
  currentProjectKey: vi.fn(() => 'test-project'),
}));

import {
  PLAN_ARCHIVE_MAX,
  clearPlanArchiveStore,
  getArchivedPlan,
  hasArchivedPlan,
  listPlanArchive,
  loadPlanArchiveForProject,
  planArchiveIds,
  upsertArchivedPlan,
  type PlanArchiveEntry,
} from './plan-archive';

function entry(id: string, savedAt: number): PlanArchiveEntry {
  return {
    id,
    sessionId: 'sess-1',
    messageId: `msg-${id}`,
    savedAt,
    plan: {
      id,
      markdown: `- [ ] CREATE (Файл: \`${id}.ts\`): step`,
      tasks: [
        {
          id: 'task-1',
          action: 'CREATE',
          filePath: `${id}.ts`,
          description: 'step',
          completed: false,
          progress: 'pending',
        },
      ],
      status: 'ready',
    },
  };
}

describe('plan-archive', () => {
  beforeEach(() => {
    localStorage.clear();
    clearPlanArchiveStore();
  });

  it('upserts and exposes ids reactively', () => {
    upsertArchivedPlan(entry('a', 1));
    expect(hasArchivedPlan('a')).toBe(true);
    expect(get(planArchiveIds).has('a')).toBe(true);
    expect(getArchivedPlan('a')?.plan.markdown).toContain('a.ts');
  });

  it('replaces the same id without growing past one slot', () => {
    upsertArchivedPlan(entry('a', 1));
    upsertArchivedPlan({ ...entry('a', 2), plan: { ...entry('a', 2).plan, markdown: 'updated' } });
    expect(listPlanArchive()).toHaveLength(1);
    expect(getArchivedPlan('a')?.plan.markdown).toBe('updated');
    expect(getArchivedPlan('a')?.savedAt).toBe(2);
  });

  it('evicts the oldest entry when exceeding the max', () => {
    for (let i = 1; i <= PLAN_ARCHIVE_MAX + 1; i++) {
      upsertArchivedPlan(entry(`p${i}`, i));
    }
    const ids = listPlanArchive().map((item) => item.id);
    expect(ids).toHaveLength(PLAN_ARCHIVE_MAX);
    expect(ids).not.toContain('p1');
    expect(hasArchivedPlan('p1')).toBe(false);
    expect(hasArchivedPlan('p2')).toBe(true);
    expect(hasArchivedPlan(`p${PLAN_ARCHIVE_MAX + 1}`)).toBe(true);
    expect(get(planArchiveIds).has('p1')).toBe(false);
  });

  it('reloads ids from localStorage for the project', () => {
    upsertArchivedPlan(entry('stored', 10));
    clearPlanArchiveStore();
    expect(get(planArchiveIds).size).toBe(0);
    loadPlanArchiveForProject('test-project');
    expect(get(planArchiveIds).has('stored')).toBe(true);
  });
});
