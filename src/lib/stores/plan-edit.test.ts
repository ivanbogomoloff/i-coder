import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { activeChatSessionId, readSessionPlan, resetChatSessions, writeSessionPlan } from './chat-sessions';
import { clearPlanArchiveStore, getArchivedPlan, upsertArchivedPlan } from './plan-archive';
import { replacePlanMarkdown } from './plan';

vi.mock('./project-history', () => ({
  currentProjectKey: vi.fn(() => 'test-project'),
}));

describe('replacePlanMarkdown', () => {
  it('rebuilds tasks from marks and leaves status and the archive snapshot', () => {
    clearPlanArchiveStore();
    resetChatSessions();
    const id = get(activeChatSessionId);
    const original = '- [ ] STEP: Один.';
    writeSessionPlan(id, { id: 'p1', markdown: original, tasks: [], status: 'ready' });
    upsertArchivedPlan({
      id: 'p1',
      sessionId: id,
      messageId: 'm1',
      savedAt: 1,
      plan: { id: 'p1', markdown: original, tasks: [], status: 'ready' },
    });

    replacePlanMarkdown('- [x] STEP: Один.\n- [/] STEP: Два.', id);

    const plan = readSessionPlan(id);
    expect(plan?.status).toBe('ready');
    expect(plan?.id).toBe('p1');
    expect(plan?.tasks.map((task) => task.progress)).toEqual(['completed', 'in_progress']);
    expect(plan?.tasks[1]?.description).toBe('STEP: Два.');
    expect(getArchivedPlan('p1')?.plan.markdown).toBe(original);
  });
});
