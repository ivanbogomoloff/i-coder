import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import { groupMessagesForDisplay } from './chat-groups';
import {
  errorFollowsDisplayGroup,
  hideLiveUnfinishedActivity,
  shouldRenderAnswerCard,
  shouldRenderAssistantSingle,
  shouldRenderToolSingle,
  shouldShowAnswerActivity,
} from './answer-visibility';
import { buildAnswerDisplayItems } from './answer-display';
import { activityBlockAction, buildActivityGroups } from './activity-groups';
import { parseDisplaySegments } from './display-segments';

function msg(
  partial: Pick<ChatMessage, 'role' | 'content'> &
    Partial<Omit<ChatMessage, 'role' | 'content' | 'id' | 'createdAt'>>,
): ChatMessage {
  return {
    id: partial.id ?? crypto.randomUUID(),
    createdAt: partial.createdAt ?? Date.now(),
    ...partial,
  };
}

describe('error-stopped turn visibility', () => {
  it('renders the plan-execution card after a nudge error even without answer text', () => {
    const messages = [
      msg({ role: 'user', content: 'Выполни план' }),
      msg({
        role: 'assistant',
        content: '<thought>Read.</thought>\n<read_file path="a.json"/>',
      }),
      msg({ role: 'tool', toolName: 'read_file', content: 'RESULT' }),
      msg({ role: 'assistant', content: '<thought>Idle.</thought>' }),
      msg({
        role: 'error',
        content: '😕 Модель несколько раз ответила без действия (10 из 16), ответ не завершён.',
        stepLimit: true,
      }),
    ];
    const groups = groupMessagesForDisplay(messages);
    expect(errorFollowsDisplayGroup(groups, 1)).toBe(true);
    const turn = groups[1];
    expect(turn.type).toBe('answer');
    if (turn.type !== 'answer') return;

    const items = buildAnswerDisplayItems(turn.messages, (m) => parseDisplaySegments(m.content));
    const activity = buildActivityGroups(items);
    const thoughts = items.flatMap((item) => (item.kind === 'thought' ? [item.body] : []));
    const hideLive = hideLiveUnfinishedActivity({
      unfinished: true,
      busy: false,
      errorAfterTurn: true,
      errorEndedTurn: true,
    });
    const showActivity = shouldShowAnswerActivity({
      groupCount: activity.length,
      thoughtCount: thoughts.length,
      attachStream: false,
      hideLive,
    });

    expect(hideLive).toBe(false);
    expect(showActivity).toBe(true);
    expect(activity.some((group) => group.kind === 'explore')).toBe(true);
    expect(
      shouldRenderAnswerCard({
        unfinished: true,
        errorAfterTurn: true,
        hideLive,
        messageCount: turn.messages.length,
        textCount: 0,
        streamTextCount: 0,
        showActivity,
        showPlanReady: false,
        showPlanQuestions: false,
        canViewPlan: false,
      }),
    ).toBe(true);
  });

  it('still renders an error-stopped card when the turn has messages but no parsed activity', () => {
    expect(
      shouldRenderAnswerCard({
        unfinished: true,
        errorAfterTurn: true,
        hideLive: false,
        messageCount: 2,
        textCount: 0,
        streamTextCount: 0,
        showActivity: false,
        showPlanReady: false,
        showPlanQuestions: false,
        canViewPlan: false,
      }),
    ).toBe(true);
  });

  it('does not hide live unfinished activity after an error, even if busy is still true', () => {
    expect(
      hideLiveUnfinishedActivity({
        unfinished: true,
        busy: true,
        errorAfterTurn: true,
        errorEndedTurn: true,
      }),
    ).toBe(false);
  });

  it('keeps hiding the unfinished card while the run is live and no error followed', () => {
    const hideLive = hideLiveUnfinishedActivity({
      unfinished: true,
      busy: true,
      errorAfterTurn: false,
      errorEndedTurn: false,
    });
    expect(hideLive).toBe(true);
    expect(
      shouldRenderAnswerCard({
        unfinished: true,
        errorAfterTurn: false,
        hideLive,
        messageCount: 3,
        textCount: 0,
        streamTextCount: 0,
        showActivity: false,
        showPlanReady: false,
        showPlanQuestions: false,
        canViewPlan: false,
      }),
    ).toBe(false);
  });

  it('builds a visible action for a tool-only history block', () => {
    const tool = msg({
      role: 'tool',
      toolName: 'read_file',
      toolPath: 'a.ts',
      content: 'RESULT read_file',
    });
    const items = buildAnswerDisplayItems([tool], () => []);
    const groups = buildActivityGroups(items);
    expect(groups).toHaveLength(1);
    expect(groups[0].blocks[0].seg).toBeUndefined();
    expect(activityBlockAction(groups[0].blocks[0])).toMatchObject({
      name: 'read_file',
      path: 'a.ts',
    });
  });

  it('keeps fallback assistant and tool singles after an error', () => {
    expect(
      shouldRenderAssistantSingle({
        textCount: 0,
        thoughtCount: 0,
        groupCount: 0,
        errorAfter: true,
        content: '<thought>Idle.</thought>',
      }),
    ).toBe(true);
    expect(
      shouldRenderToolSingle({
        groupCount: 0,
        errorAfter: true,
        message: msg({ role: 'tool', toolName: 'custom_tool', content: 'RESULT' }),
      }),
    ).toBe(true);
  });
});
