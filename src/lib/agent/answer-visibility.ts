import type { ChatMessage } from '../types';
import type { DisplayGroup } from './chat-groups';

/** True when the next display group is an error card for this turn. */
export function errorFollowsDisplayGroup(groups: DisplayGroup[], index: number): boolean {
  const next = groups[index + 1];
  return next?.type === 'single' && next.message.role === 'error';
}

/**
 * True when this single sits in a turn that later ends with an error,
 * before the next user/system message or another answer card.
 */
export function errorFollowsDisplaySingle(groups: DisplayGroup[], index: number): boolean {
  for (let i = index + 1; i < groups.length; i++) {
    const group = groups[i];
    if (group.type === 'answer') return false;
    if (group.message.role === 'error') return true;
    if (group.message.role === 'user' || group.message.role === 'system') return false;
  }
  return false;
}

/** Live strip owns the unfinished turn only while the run is still going and no error followed. */
export function hideLiveUnfinishedActivity(opts: {
  unfinished: boolean;
  busy: boolean;
  errorAfterTurn: boolean;
  errorEndedTurn: boolean;
}): boolean {
  return opts.unfinished && opts.busy && !opts.errorAfterTurn && !opts.errorEndedTurn;
}

export function shouldShowAnswerActivity(opts: {
  groupCount: number;
  thoughtCount: number;
  attachStream: boolean;
  hideLive: boolean;
}): boolean {
  return (opts.groupCount > 0 || opts.thoughtCount > 0) && !opts.attachStream && !opts.hideLive;
}

/**
 * Answer / steps card stays on screen when the turn has messages and either
 * an error follows or the usual visible body is present.
 */
export function shouldRenderAnswerCard(opts: {
  unfinished: boolean;
  errorAfterTurn: boolean;
  hideLive: boolean;
  messageCount: number;
  textCount: number;
  streamTextCount: number;
  showActivity: boolean;
  showPlanReady: boolean;
  showPlanQuestions: boolean;
  canViewPlan: boolean;
}): boolean {
  // After any error the saved turn must stay on screen. While the run is live
  // the unfinished card stays hidden so the live strip is the only activity.
  if (opts.errorAfterTurn && opts.messageCount > 0) return true;
  if (opts.unfinished && opts.messageCount > 0 && !opts.hideLive) return true;
  return (
    opts.textCount > 0 ||
    opts.streamTextCount > 0 ||
    opts.showActivity ||
    opts.showPlanReady ||
    opts.showPlanQuestions ||
    opts.canViewPlan
  );
}

/** Fallback assistant bubble: after an error, keep the stored reply even without parsed actions. */
export function shouldRenderAssistantSingle(opts: {
  textCount: number;
  thoughtCount: number;
  groupCount: number;
  errorAfter: boolean;
  content: string;
}): boolean {
  if (opts.textCount > 0 || opts.thoughtCount > 0 || opts.groupCount > 0) return true;
  return opts.errorAfter && !!opts.content.trim();
}

/** Fallback tool bubble: after an error, keep the tool result even without an activity group. */
export function shouldRenderToolSingle(opts: {
  groupCount: number;
  errorAfter: boolean;
  message: ChatMessage;
}): boolean {
  if (opts.groupCount > 0) return true;
  return opts.errorAfter && opts.message.role === 'tool' && !!opts.message.content.trim();
}
