<script lang="ts">
  import { revealTreePath } from '../lib/fs/store';
  import { showTab } from '../lib/fs/editor';
  import { stripCodeIndexBlocks } from '../lib/agent/code-index-block';
  import { openSessionDbQuery } from '../lib/db/agent-run';
  import { pendingIndexSearch } from '../lib/stores/index-search';
  import { intlLocale, locale, t } from '../lib/i18n';
  import { focusExistingPlanTab, openArchivedPlan, planState } from '../lib/stores/plan';
  import { getArchivedPlan, planArchiveIds } from '../lib/stores/plan-archive';
  import { extractPlanMarkdown, planChatPreview } from '../lib/agent/plan-checklist';
  import {
    parseDisplaySegments,
    dbQueryText,
    hasDoneTag,
    segmentsForFinalReply,
    type DisplaySegment,
  } from '../lib/agent/display-segments';
  import {
    formatHistoryFromGroups,
    groupMessagesForDisplay,
    isFinalAssistantMessage,
    isInternalToolMessage,
    isRetryableUserTurn,
    type DisplayGroup,
  } from '../lib/agent/chat-groups';
  import { isAppliedCommandContent, loopRefusedAction } from '../lib/agent/loop-feedback';
  import { buildAnswerDisplayItems, type AnswerDisplayItem } from '../lib/agent/answer-display';
  import { agentTurnDiff } from '../lib/agent/agent-review';
  import { openAgentDiff } from '../lib/git/diff-tab';
  import {
    activityBlockAction,
    buildActivityGroups,
    isExploreOnlyActivity,
    latestActivityStatus,
    switchModeStatus,
    type ActivityGroup,
  } from '../lib/agent/activity-groups';
  import {
    errorFollowsDisplayGroup,
    errorFollowsDisplaySingle,
    hideLiveUnfinishedActivity,
    shouldRenderAnswerCard,
    shouldRenderAssistantSingle,
    shouldRenderToolSingle,
    shouldShowAnswerActivity,
  } from '../lib/agent/answer-visibility';
  import {
    isProviderHttpErrorStatus,
    providerChatErrorShowsCode,
  } from '../lib/llm/client';
  import type { StreamPhase } from '../lib/llm/icoder-stream';
  import {
    AlertTriangle,
    ArrowRightLeft,
    Braces,
    CodeXml,
    Copy,
    File,
    FileText,
    Folder,
    Pencil,
    Plus,
    Repeat,
    RotateCcw,
    Search,
    Terminal,
    X,
  } from 'lucide-svelte';
  import type { ChatMessage as ChatMsg, ChatMode, ContextItem } from '../lib/types';
  import type { DbClientSession } from '../lib/stores/chat-sessions';
  import { productFeatures } from '../lib/product/features';
  import { openPaymentsPage } from '../lib/payments/open';
  import { isPersonalDataChatError } from '../lib/llm/personal-data-files';
  import { formatAskAnswersForCopy } from '../lib/chat/answer-options';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import ChatMessage from './ChatMessage.svelte';
  import PlanQuestionsForm from './PlanQuestionsForm.svelte';
  import ChatPaywallMessage from './ChatPaywallMessage.svelte';
  import ChatActivityBubble from './ChatActivityBubble.svelte';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import {
    actionLang,
    commandOutput,
    commandRejectedBeforeRun,
    commandStillRunning,
    commandText,
    editPreview,
    formatActivityTime,
    formatActivityTimeTitle,
    needsBubbleExpand,
    otherActionText,
  } from '../lib/chat/activity-bubble';

  let {
    messages,
    streaming = '',
    busy = false,
    stopCooldown = false,
    mode,
    phase = null,
    toolLine = null,
    dbClientSession = null,
    interactive = true,
    answers = false,
    onOpenFile = () => {},
    onToast,
    onPickAnswer,
    onSubmitPlanQuestions,
    onRetry,
    onRetryUser,
    onShowPersonalData,
    personalDataBusy = false,
  }: {
    messages: ChatMsg[];
    streaming?: string;
    busy?: boolean;
    stopCooldown?: boolean;
    mode: ChatMode;
    phase?: StreamPhase | null;
    toolLine?: string | null;
    dbClientSession?: DbClientSession | null;
    /** Review threads render the same controls but do not open editor tabs. */
    interactive?: boolean;
    answers?: boolean;
    onOpenFile?: (path: string) => void;
    onToast: ToastHandler;
    onPickAnswer?: (option: string) => void;
    onSubmitPlanQuestions?: (answers: Record<string, string>) => void;
    onRetry?: (errorId: string) => void;
    onRetryUser?: (userMsgId: string) => void;
    onShowPersonalData?: (errorId: string) => void;
    personalDataBusy?: boolean;
  } = $props();

  const shownPhase = $derived(phase);
  const canPickAnswer = $derived(answers);

  let phaseWaitStartedAt = $state(0);
  let phaseWaitNow = $state(0);
  let expandedContextId = $state<string | null>(null);

  function formatPhaseWait(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    if (minutes < 1) return $t('chat.time.seconds', { seconds });
    return $t('chat.time.minutesSeconds', { minutes, seconds });
  }

  function isVisionPhaseMessage(message: string): boolean {
    return (
      message === 'Распознаю изображение…' ||
      message === 'Распознаю изображение...' ||
      message === 'Reading the image...' ||
      message === 'Reading the image…' ||
      message === $t('chat.phase.vision')
    );
  }

  function isStockPhaseMessage(message: string): boolean {
    return (
      message === 'Анализ задачи...' ||
      message === 'Analyzing the task...' ||
      message === 'Рассуждение модели...' ||
      message === 'Model is reasoning...' ||
      message === 'Формирование ответа...' ||
      message === 'Writing the reply...' ||
      message === $t('chat.phase.thinking') ||
      message === $t('chat.phase.reasoning') ||
      message === $t('chat.phase.generating')
    );
  }

  function phaseLabel(p: StreamPhase): string {
    const raw = p.message?.trim() ?? '';
    const base = isVisionPhaseMessage(raw)
      ? $t('chat.phase.vision')
      : !raw || isStockPhaseMessage(raw)
        ? p.phase === 'reasoning'
          ? $t('chat.phase.reasoning')
          : p.phase === 'generating'
            ? $t('chat.phase.generating')
            : $t('chat.phase.thinking')
        : raw;
    if (phaseWaitStartedAt <= 0) return base;
    const elapsed = Math.max(0, phaseWaitNow - phaseWaitStartedAt);
    return $t('chat.phase.withWait', {
      base: base.replace(/\.\.\.$/, ''),
      wait: formatPhaseWait(elapsed),
    });
  }

  $effect(() => {
    if (!shownPhase) {
      phaseWaitStartedAt = 0;
      return;
    }
    phaseWaitStartedAt = Date.now();
    phaseWaitNow = phaseWaitStartedAt;
    const timer = setInterval(() => {
      phaseWaitNow = Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });

  function openPath(path: string) {
    if (!interactive || !path) return;
    onOpenFile(path);
  }

  function openPlan(planId: string) {
    if (!interactive) return;
    openArchivedPlan(planId);
  }

  function pickAnswer(option: string) {
    if (!onPickAnswer || busy || stopCooldown) return;
    const text = option.trim();
    if (!text) return;
    onPickAnswer(text);
  }

  function retryError(errorId: string) {
    onRetry?.(errorId);
  }

  function showPersonalDataFiles(errorId: string) {
    if (!interactive) return;
    onShowPersonalData?.(errorId);
  }

  function toggleContext(id: string) {
    expandedContextId = expandedContextId === id ? null : id;
  }

  function contextItemLabel(item: ContextItem): string {
    if (item.kind === 'tree') return $t('chat.context.tree');
    if (item.kind === 'compare') return $t('chat.context.compare');
    if (item.kind === 'http') return $t('chat.context.http');
    if (item.kind === 'plan') return $t('chat.context.plan');
    const base = item.path.split('/').pop() ?? item.path;
    if (item.kind === 'diff') return `${base} diff`;
    if (item.kind === 'conflict') return $t('chat.context.conflicts', { base });
    return base + (item.kind === 'directory' ? '/' : '');
  }

  function openContextItem(item: ContextItem) {
    if (!interactive) return;
    if (item.kind === 'tree' || item.kind === 'http') return;
    if (item.kind === 'plan') {
      focusExistingPlanTab();
      return;
    }
    if (item.kind === 'compare') {
      showTab(item.path);
      return;
    }
    onOpenFile(item.path);
  }

  function contextItemTitle(item: ContextItem): string {
    const parts = [item.path];
    if (item.note) parts.push(item.note);
    else if (item.status === 'truncated') parts.push($t('chat.context.truncated'));
    else if (item.status === 'sample') parts.push($t('chat.context.sample'));
    else if (item.status === 'ignored') parts.push($t('chat.context.ignored'));
    return parts.join(' — ');
  }

  function hasContextWarn(item: ContextItem): boolean {
    return item.status === 'truncated' || item.status === 'sample' || item.status === 'ignored';
  }
  function toolLabel(name?: string, content?: string) {
    if (
      name === 'plan_write_blocked' ||
      (content &&
        /Write (actions|tags) are (disabled|forbidden) in Plan mode|Write-теги в Plan mode запрещены|Write actions are disabled in Plan mode|Editing is unavailable in plan mode|В режиме плана редактирование недоступно/i.test(
          content,
        ))
    ) {
      return $t('chat.tool.writeBlocked');
    }
    if (name === 'plan_create_missing') {
      return $t('chat.tool.planFilesMissing');
    }
    if (name === 'nudge') {
      return $t('chat.tool.nudge');
    }
    switch (name) {
      case 'read_file':
        return $t('chat.tool.readFile');
      case 'create_file':
        return $t('chat.tool.createFile');
      case 'edit_file':
        return $t('chat.tool.editFile');
      case 'edit_script':
        return $t('chat.tool.editScript');
      case 'list_directory':
      case 'list_dir':
        return $t('chat.tool.listDirectory');
      case 'delete_directory':
        return $t('chat.tool.deleteDirectory');
      case 'delete_file':
        return $t('chat.tool.deleteFile');
      case 'rename_file':
        return $t('chat.tool.renameFile');
      case 'start_stage':
        return $t('chat.tool.startStage');
      case 'complete_stage':
        return $t('chat.tool.completeStage');
      case 'write_file':
        return $t('chat.tool.writeFile');
      case 'apply_patch':
        return $t('chat.tool.applyPatch');
      case 'run_command':
        return $t('chat.tool.runCommand');
      case 'switch_mode':
        return $t('chat.activity.switchMode');
      default:
        return name ?? 'tool';
    }
  }

  const PLAN_HIDDEN_WRITE_ACTIONS = new Set([
    'create_file',
    'edit_file',
    'delete_directory',
    'delete_file',
    'rename_file',
    'write_file',
    'apply_patch',
  ]);

  function segmentsOf(content: string): DisplaySegment[] {
    try {
      return parseDisplaySegments(content);
    } catch (e) {
      console.error('Failed to parse chat history message:', e);
      return [{ kind: 'text', body: content }];
    }
  }

  function visibleSegments(content: string, hidePlanExtras: boolean): DisplaySegment[] {
    return segmentsOf(content).filter((seg) => {
      if (seg.kind === 'done' || seg.kind === 'context_tag') return false;
      if (hidePlanExtras && seg.kind === 'text') return false;
      if (seg.kind === 'action' && seg.name === 'plan_questions') return false;
      if (
        hidePlanExtras &&
        seg.kind === 'action' &&
        PLAN_HIDDEN_WRITE_ACTIONS.has(seg.name)
      ) {
        return false;
      }
      return true;
    });
  }

  /** Final answer card: hide thought; promote it to body when there is no plain text. */
  function answerVisibleSegments(
    content: string,
    hidePlanExtras: boolean,
    isFinal: boolean,
  ): DisplaySegment[] {
    const segs = visibleSegments(content, hidePlanExtras);
    if (!isFinal || hidePlanExtras) return segs;
    return segmentsForFinalReply(segs);
  }
  const streamIsFinal = $derived(!!streaming && hasDoneTag(streaming));

  const displayGroups = $derived(
    groupMessagesForDisplay(messages, streamIsFinal),
  );

  const lastAnswerGroupIndex = $derived.by(() => {
    for (let i = displayGroups.length - 1; i >= 0; i--) {
      if (displayGroups[i].type === 'answer') return i;
    }
    return -1;
  });

  let expandedActivity = $state<Record<string, boolean>>({});
  /** User toggles of Исследование / Правки. Missing key means the default. */
  let activityDetailsChoice = $state<Record<string, boolean>>({});

  function activitySectionOpen(key: string, defaultOpen: boolean): boolean {
    return key in expandedActivity ? expandedActivity[key] : defaultOpen;
  }

  function toggleActivity(key: string, defaultOpen = false) {
    expandedActivity = { ...expandedActivity, [key]: !activitySectionOpen(key, defaultOpen) };
  }

  function activityDetailsOpen(key: string, defaultOpen: boolean): boolean {
    return key in activityDetailsChoice ? activityDetailsChoice[key] : defaultOpen;
  }

  function onActivityDetailsToggle(key: string, event: Event, defaultOpen: boolean) {
    const el = event.currentTarget;
    if (!(el instanceof HTMLDetailsElement)) return;
    if (el.open === defaultOpen && !(key in activityDetailsChoice)) return;
    activityDetailsChoice = { ...activityDetailsChoice, [key]: el.open };
  }

  function turnIdOf(list: { agentTurnId?: string }[]): string {
    for (let i = list.length - 1; i >= 0; i--) {
      const id = list[i]?.agentTurnId;
      if (id) return id;
    }
    return '';
  }

  function openReviewedSql(sql: string) {
    if (!interactive) return;
    const client = dbClientSession;
    if (!client || !sql.trim()) return;
    void openSessionDbQuery({
      connectionId: client.connectionId,
      database: client.database,
      sql,
    }).catch((error: unknown) => console.warn('open sql', error));
  }

  async function copyReviewedCommand(command: string) {
    const text = command.trim();
    if (!text) {
      onToast($t('chat.toast.nothingToCopy'));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onToast($t('chat.code.copied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function openReviewedFile(turnId: string, path: string) {
    if (!interactive) return;
    const diff = turnId ? agentTurnDiff(turnId, path) : null;
    if (!diff) {
      onOpenFile(path);
      return;
    }
    openAgentDiff(path, turnId, diff.before, diff.after);
  }

  const FILE_OPEN_ACTIONS = new Set([
    'create_file',
    'edit_file',
    'read_file',
    'write_file',
    'apply_patch',
    'delete_file',
    'delete_directory',
    'rename_file',
  ]);

  const DIR_REVEAL_ACTIONS = new Set(['list_directory', 'list_dir']);

  function actionIcon(name: string) {
    switch (name) {
      case 'edit_file':
      case 'edit_script':
      case 'write_file':
      case 'apply_patch':
        return Pencil;
      case 'create_file':
        return Plus;
      case 'delete_file':
      case 'delete_directory':
        return X;
      case 'rename_file':
        return ArrowRightLeft;
      case 'search_code':
        return Search;
      case 'read_file':
        return FileText;
      case 'list_directory':
      case 'list_dir':
        return Folder;
      case 'run_command':
        return Terminal;
      case 'switch_mode':
        return Repeat;
      default:
        return File;
    }
  }

  function actionTip(name: string, incomplete?: boolean): string {
    const label = toolLabel(name);
    return incomplete ? $t('chat.activity.incomplete', { label }) : label;
  }

  /** Rename rows store both sides as `from → to`. Open the file that exists now. */
  function pathToOpen(path: string): string {
    const arrow = path.lastIndexOf(' → ');
    return arrow >= 0 ? path.slice(arrow + ' → '.length) : path;
  }

  function isExploreError(content?: string): boolean {
    return !!content && /^Error\b/i.test(content.trim());
  }

  /** First line of a kept explore error, without the rest of the tool dump. */
  function exploreErrorStatus(content?: string): string {
    if (!isExploreError(content)) return '';
    return content!.trim().split('\n')[0] ?? '';
  }

  function textSegments(segs: DisplaySegment[]) {
    return segs.filter((s): s is Extract<DisplaySegment, { kind: 'text' }> => s.kind === 'text');
  }

  function textItemsOf(items: AnswerDisplayItem[]) {
    return items.filter(
      (item): item is Extract<AnswerDisplayItem, { kind: 'text' }> => item.kind === 'text',
    );
  }

  function thoughtBodies(items: AnswerDisplayItem[]): string[] {
    return items.flatMap((item) =>
      item.kind === 'thought' && item.body.trim() ? [item.body.trim()] : [],
    );
  }

  /** Short plain preview of the plan attached to this answer, not the tab that is open now. */
  function planCardPreview(planId: string | undefined, content: string, archiveIds: Set<string>): string {
    const archived = planId && archiveIds.has(planId) ? getArchivedPlan(planId)?.plan.markdown.trim() ?? '' : '';
    const markdown = archived || (content ? extractPlanMarkdown(content) : '');
    return planChatPreview(markdown);
  }

  function actionsOf(segs: DisplaySegment[]) {
    return segs.flatMap((s) => (s.kind === 'action' ? [{ name: s.name, path: s.path }] : []));
  }

  /** Assistant message plus tool results that belong to it, for the activity toggle. */
  function messageWithFollowingTools(m: ChatMsg): ChatMsg[] {
    const msgs = messages;
    const idx = msgs.findIndex((x) => x.id === m.id);
    if (idx < 0) return [m];
    const out = [m];
    for (let i = idx + 1; i < msgs.length; i++) {
      if (msgs[i].role !== 'tool') break;
      out.push(msgs[i]);
    }
    return out;
  }

  /** Tool singles already shown under the preceding assistant fallback. */
  function toolCoveredByAssistantFallback(groupIndex: number): boolean {
    for (let i = groupIndex - 1; i >= 0; i--) {
      const group = displayGroups[i];
      if (group.type !== 'single') return false;
      if (group.message.role === 'tool') continue;
      return group.message.role === 'assistant';
    }
    return false;
  }

  const errorEndedTurn = $derived(messages.at(-1)?.role === 'error');

  const liveTurnMessages = $derived.by(() => {
    if (!busy || errorEndedTurn) return [] as ChatMsg[];
    const msgs = messages;
    let start = 0;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') {
        start = i + 1;
        break;
      }
    }
    return msgs.slice(start);
  });

  const liveTurnIds = $derived(new Set(liveTurnMessages.map((m) => m.id)));

  const liveActivityItems = $derived.by(() => {
    if (!busy) return [] as AnswerDisplayItem[];
    const turn = liveTurnMessages.slice();
    if (streaming) {
      turn.push({
        id: 'stream',
        role: 'assistant',
        content: streaming,
        planReply: mode === 'plan' ? true : undefined,
        createdAt: 0,
      });
    }
    return buildAnswerDisplayItems(turn, (m) => visibleSegments(m.content, !!m.planReply));
  });

  function activityItemsForDisplay(
    items: AnswerDisplayItem[],
    turn: ChatMsg[] = [],
  ): AnswerDisplayItem[] {
    return items.filter((item) => {
      if (item.kind === 'action' && item.seg.name === 'run_command') {
        if (commandRejectedBeforeRun(item.result?.content)) return false;
        return !loopRefusedAction('run_command', item.seg.path, item.result?.content, turn);
      }
      if (item.kind === 'action' && loopRefusedAction(item.seg.name, item.seg.path, item.result?.content, turn)) {
        return false;
      }
      if (item.kind === 'tool' && item.message.toolName === 'run_command') {
        if (commandRejectedBeforeRun(item.message.content)) return false;
        return !loopRefusedAction('run_command', item.message.toolPath, item.message.content, turn);
      }
      if (item.kind === 'tool' && isInternalToolMessage(item.message)) return false;
      return true;
    });
  }

  const liveGroups = $derived(
    buildActivityGroups(activityItemsForDisplay(liveActivityItems, liveTurnMessages)),
  );

  const activityLine = $derived.by(() => {
    if (!busy) return null;
    if (mode === 'plan') return toolLine;
    if (toolLine) return toolLine;
    if (streaming) {
      return latestActivityStatus(actionsOf(visibleSegments(streaming, false)));
    }
    return latestActivityStatus(
      activityItemsForDisplay(liveActivityItems, liveTurnMessages).flatMap((item) =>
        item.kind === 'action' ? [{ name: item.seg.name, path: item.seg.path }] : [],
      ),
    );
  });
  /** Last answer group absorbs streaming content when stream is final. */
  const streamMergedIntoAnswer = $derived.by(() => {
    if (!streamIsFinal || !displayGroups.length) return false;
    const last = displayGroups[displayGroups.length - 1];
    return last.type === 'answer';
  });
  function answerMetaMessage(group: Extract<DisplayGroup, { type: 'answer' }>): ChatMsg | null {
    for (let i = group.messages.length - 1; i >= 0; i--) {
      const m = group.messages[i];
      if (m.role === 'assistant' && isFinalAssistantMessage(m)) return m;
    }
    for (let i = group.messages.length - 1; i >= 0; i--) {
      if (group.messages[i].role === 'assistant') return group.messages[i];
    }
    return null;
  }

  function groupKey(g: DisplayGroup, index: number): string {
    if (g.type === 'single') return g.message.id;
    return `answer:${g.messages.map((m) => m.id).join(',')}:${index}`;
  }

  function pad2(n: number) {
    return n < 10 ? `0${n}` : String(n);
  }

  /** Clock label under a message, same as the right-hand chat. */
  function formatMsgTime(ts: number | undefined): string | null {
    if (ts == null || !Number.isFinite(ts)) return null;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return null;
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    if (sameDay) return hm;
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)} ${hm}`;
  }

  function formatMsgTimeTitle(ts: number | undefined): string {
    if (ts == null || !Number.isFinite(ts)) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(intlLocale($locale));
  }

  function activityTimeLabel(ts: number | undefined): string {
    return formatActivityTime(ts) ?? '';
  }

  function activityTimeTitle(ts: number | undefined): string {
    return formatActivityTimeTitle(ts, intlLocale($locale));
  }

  function errorCodeLine(traceId: string | undefined | null): string {
    const id = (traceId ?? '').trim() || '—';
    return $t('chat.error.code', { id });
  }

  function messageCopyText(m: ChatMsg): string {
    if (m.role === 'user') return m.displayContent ?? stripCodeIndexBlocks(m.content);
    if (m.role === 'error' && providerChatErrorShowsCode(m)) {
      return `${errorCodeLine(m.errorTraceId)}\n${m.content}`;
    }
    if (m.role === 'assistant') return formatAskAnswersForCopy(m.content);
    return m.content;
  }

  async function copyMessage(m: ChatMsg) {
    const text = messageCopyText(m);
    if (!text.trim()) {
      onToast($t('chat.toast.nothingToCopy'));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onToast($t('chat.toast.messageCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  async function copyAnswerGroup(group: Extract<DisplayGroup, { type: 'answer' }>) {
    const text = formatHistoryFromGroups([{ type: 'answer', messages: group.messages }], toolLabel);
    if (!text.trim()) {
      onToast($t('chat.toast.nothingToCopy'));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onToast($t('chat.toast.messageCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  function transcriptMessages(): ChatMsg[] {
    const out: ChatMsg[] = [];
    const seen = new Set<string>();
    for (const group of displayGroups) {
      const chunk = group.type === 'answer' ? group.messages : [group.message];
      for (const message of chunk) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        out.push(message);
      }
    }
    for (const message of liveTurnMessages) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      out.push(message);
    }
    return out;
  }

  /** Later poll results belong to the command that is still running. */
  function resolvedCommandResult(result?: ChatMsg): ChatMsg | undefined {
    if (!result) return result;
    const messages = transcriptMessages();
    let latest = isAppliedCommandContent(result.content) ? result : undefined;
    if (!latest) {
      const start = messages.findIndex((message) => message.id === result.id);
      for (let i = (start >= 0 ? start : messages.length) - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.role !== 'tool') continue;
        if (message.toolName !== 'run_command' && message.toolName !== 'poll_command') continue;
        if (!isAppliedCommandContent(message.content)) continue;
        latest = message;
        break;
      }
    }
    if (!latest) return result;
    let seen = false;
    for (const message of messages) {
      if (!seen) {
        if (message.id === latest.id) seen = true;
        continue;
      }
      if (message.role === 'tool' && message.toolName === 'run_command') return latest;
      if (
        message.role === 'tool' &&
        message.toolName === 'poll_command' &&
        isAppliedCommandContent(message.content)
      ) {
        latest = message;
      }
    }
    return latest;
  }

  let exploreMenuOpen = $state(false);
  let exploreMenuX = $state(0);
  let exploreMenuY = $state(0);
  let exploreMenuSelected = $state('');
  let exploreMenuAll = $state('');

  function openExploreMenu(event: MouseEvent, block: HTMLElement) {
    event.preventDefault();
    event.stopPropagation();
    exploreMenuSelected = window.getSelection()?.toString() ?? '';
    exploreMenuAll = block.innerText ?? '';
    exploreMenuX = event.clientX;
    exploreMenuY = event.clientY;
    exploreMenuOpen = true;
  }

  async function copyExploreText(text: string) {
    exploreMenuOpen = false;
    if (!text.trim()) {
      onToast($t('chat.toast.nothingToCopy'));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onToast($t('chat.toast.messageCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
  }

  const exploreMenuItems = $derived.by((): MenuItem[] => [
    {
      id: 'copy-selected',
      label: $t('chat.action.copy'),
      disabled: !exploreMenuSelected.trim(),
      onclick: () => void copyExploreText(exploreMenuSelected),
    },
    {
      id: 'copy-all',
      label: $t('chat.activity.copyAll'),
      disabled: !exploreMenuAll.trim(),
      onclick: () => void copyExploreText(exploreMenuAll),
    },
  ]);
</script>

<div class="transcript">
  <ContextMenu
    open={exploreMenuOpen}
    x={exploreMenuX}
    y={exploreMenuY}
    items={exploreMenuItems}
    onClose={() => (exploreMenuOpen = false)}
  />
    {#snippet activityGroupList(groups: ActivityGroup[], turnId: string, listKey: string, defaultOpen: boolean, keepExploreErrors = false, thoughts: string[] = [])}
      <div class="activity-groups">
        {#if thoughts.length && !groups.some((group) => group.kind === 'explore')}
          {@const detailsKey = `${listKey}:explore`}
          <details
            class="activity-group explore-copy"
            open={activityDetailsOpen(detailsKey, defaultOpen)}
            ontoggle={(e) => onActivityDetailsToggle(detailsKey, e, defaultOpen)}
            oncontextmenu={(e) => openExploreMenu(e, e.currentTarget as HTMLElement)}
          >
            <summary>{$t('chat.activity.group.explore')} · {thoughts.length}</summary>
            {#each thoughts as body, i (`${listKey}:thought:${i}`)}
              <p class="plan-thought">{body}</p>
            {/each}
          </details>
        {/if}
        {#each groups as group (group.kind)}
          {@const detailsKey = `${listKey}:${group.kind}`}
          {@const groupThoughts = group.kind === 'explore' ? thoughts : []}
          {@const visibleBlocks = group.blocks.filter((block) => {
            const seg = activityBlockAction(block);
            if (!seg) return false;
            if (!keepExploreErrors && group.kind === 'explore' && isExploreError(block.result?.content)) {
              return false;
            }
            if (seg.name === 'poll_command') return false;
            if (seg.name === 'run_command' && commandRejectedBeforeRun(block.result?.content)) {
              return false;
            }
            if (loopRefusedAction(seg.name, seg.path, block.result?.content, transcriptMessages())) {
              return false;
            }
            return true;
          })}
          {#if visibleBlocks.length || groupThoughts.length}
          <details
            class="activity-group"
            class:explore-copy={group.kind === 'explore'}
            open={activityDetailsOpen(detailsKey, defaultOpen)}
            ontoggle={(e) => onActivityDetailsToggle(detailsKey, e, defaultOpen)}
            oncontextmenu={group.kind === 'explore'
              ? (e) => openExploreMenu(e, e.currentTarget as HTMLElement)
              : undefined}
          >
            <summary>{group.label} · {visibleBlocks.length + groupThoughts.length}</summary>
            {#each groupThoughts as body, i (`${listKey}:thought:${i}`)}
              <p class="plan-thought">{body}</p>
            {/each}
            {#each visibleBlocks as block (block.key)}
              {@const seg = activityBlockAction(block)}
              {#if seg}
                {@const filePath = seg.path && FILE_OPEN_ACTIONS.has(seg.name) ? seg.path : ''}
                {@const hasDiff = !!(
                  filePath &&
                  (seg.name === 'create_file' || seg.name === 'edit_file') &&
                  turnId &&
                  agentTurnDiff(turnId, filePath)
                )}
                {@const BubbleIcon = actionIcon(seg.name)}
                {@const bubbleIconTitle = actionTip(seg.name, seg.incomplete)}
                {#if group.kind === 'switch'}
                  {@const Icon = actionIcon(seg.name)}
                  <div class="file-action-row flat">
                    <span class="action-icon" title={actionTip(seg.name, seg.incomplete)}>
                      <Icon size={14} />
                    </span>
                    <span class="action-path plain">{switchModeStatus(seg.path)}</span>
                  </div>
                {:else if group.kind === 'edit'}
                  {@const preview = editPreview(seg, turnId)}
                  {@const created = seg.name === 'create_file' && !!preview.fallback}
                  {@const hunkEdit = seg.name === 'edit_file' || seg.name === 'edit_script'}
                  {@const editText = created ? preview.fallback : hunkEdit || preview.rows.length ? '' : preview.fallback}
                  <ChatActivityBubble
                    title={seg.path || actionTip(seg.name, seg.incomplete)}
                    titleHint={seg.path}
                    added={preview.added}
                    deleted={preview.deleted}
                    code={editText}
                    language={actionLang(seg)}
                    path={filePath}
                    diffRows={created ? [] : preview.rows}
                    canExpand={needsBubbleExpand([
                      created || (!hunkEdit && !preview.rows.length)
                        ? editText
                        : preview.rows.map((row) => row.text).join('\n'),
                    ])}
                    icon={BubbleIcon}
                    iconTitle={bubbleIconTitle}
                    time={activityTimeLabel(block.at)}
                    timeTitle={activityTimeTitle(block.at)}
                    onTitle={filePath ? () => openPath(pathToOpen(filePath)) : undefined}
                    onDiff={hasDiff ? () => openReviewedFile(turnId, filePath) : undefined}
                  />
                {:else if seg.name === 'run_command'}
                  {@const command = commandText(seg)}
                  {@const commandResult = resolvedCommandResult(block.result)}
                  {@const running = commandStillRunning(commandResult?.content)}
                  {@const output = commandOutput(commandResult?.content)}
                  <ChatActivityBubble
                    title={$t('chat.tool.runCommand')}
                    titleHint={command}
                    code={command}
                    language={actionLang(seg)}
                    {output}
                    status={running ? $t('chat.activity.commandRunning') : ''}
                    canExpand={needsBubbleExpand([command, output])}
                    headerActionLabel={$t('chat.action.copy')}
                    headerActionIcon
                    icon={BubbleIcon}
                    iconTitle={bubbleIconTitle}
                    time={activityTimeLabel(block.at)}
                    timeTitle={activityTimeTitle(block.at)}
                    onHeaderAction={() => void copyReviewedCommand(command)}
                  />
                {:else}
                  {@const sql = seg.name === 'db' ? dbQueryText(seg.attrs, seg.body) : ''}
                  {@const urlTitle =
                    seg.name === 'fetch_page_text' && seg.path
                      ? $t('chat.activity.urlRequest', { url: seg.path })
                      : ''}
                  {@const dirTitle = DIR_REVEAL_ACTIONS.has(seg.name)
                    ? seg.path
                      ? $t('chat.activity.listDirectoryTitle', { path: seg.path })
                      : $t('chat.activity.listDirectory')
                    : ''}
                  {@const bubbleTitle =
                    urlTitle || dirTitle || seg.path || actionTip(seg.name, seg.incomplete)}
                  {@const openBubble = filePath
                    ? () => openPath(pathToOpen(filePath))
                    : DIR_REVEAL_ACTIONS.has(seg.name) && seg.path && seg.path !== './'
                      ? () => void revealTreePath(seg.path ?? '')
                      : sql && dbClientSession
                        ? () => openReviewedSql(sql)
                        : undefined}
                  {#if group.kind === 'explore'}
                    <ChatActivityBubble
                      title={bubbleTitle}
                      titleHint={bubbleTitle}
                      status={keepExploreErrors ? exploreErrorStatus(block.result?.content) : ''}
                      icon={BubbleIcon}
                      iconTitle={bubbleIconTitle}
                      time={activityTimeLabel(block.at)}
                      timeTitle={activityTimeTitle(block.at)}
                      onTitle={openBubble}
                    />
                  {:else}
                    {@const payload = otherActionText(seg, block.result)}
                    <ChatActivityBubble
                      title={bubbleTitle}
                      titleHint={payload}
                      code={payload}
                      language={actionLang(seg)}
                      path={filePath}
                      canExpand={needsBubbleExpand([payload])}
                      icon={BubbleIcon}
                      iconTitle={bubbleIconTitle}
                      time={activityTimeLabel(block.at)}
                      timeTitle={activityTimeTitle(block.at)}
                      onTitle={openBubble}
                    />
                  {/if}
                {/if}
              {/if}
            {/each}
          </details>
          {/if}
        {/each}
      </div>
    {/snippet}
    {#each displayGroups as g, gi (groupKey(g, gi))}
      {#if g.type === 'answer'}
        {@const meta = answerMetaMessage(g)}
        {@const timeLabel = meta ? formatMsgTime(meta.createdAt) : null}
        {@const attachStream = !!g.streamAttached && !!streaming}
        {@const errorAfterTurn = errorFollowsDisplayGroup(displayGroups, gi)}
        {@const keepTurnHistory = !!g.unfinished || errorAfterTurn}
        {@const items = buildAnswerDisplayItems(g.messages, (m) =>
          answerVisibleSegments(
            m.content,
            !!m.planReply && !keepTurnHistory,
            !keepTurnHistory && isFinalAssistantMessage(m),
          ),
        )}
        {@const groups = buildActivityGroups(activityItemsForDisplay(items, g.messages))}
        {@const textItems = textItemsOf(items)}
        {@const streamText = attachStream
          ? textSegments(answerVisibleSegments(streaming, mode === 'plan', true))
          : []}
        {@const activityKey = g.messages.map((m) => m.id).join(',')}
        {@const planThoughts = g.messages.some((m) => m.planReply) ? thoughtBodies(items) : []}
        {@const stepThoughts = keepTurnHistory ? thoughtBodies(items) : planThoughts}
        {@const hideLiveUnfinished = hideLiveUnfinishedActivity({
          unfinished: !!g.unfinished,
          busy,
          errorAfterTurn,
          errorEndedTurn,
        })}
        {@const showActivityToggle = shouldShowAnswerActivity({
          groupCount: groups.length,
          thoughtCount: stepThoughts.length,
          attachStream,
          hideLive: hideLiveUnfinished,
        })}
        {@const activityDefault = !!g.unfinished || (gi === lastAnswerGroupIndex && !busy)}
        {@const activityOpen = activitySectionOpen(activityKey, activityDefault)}
        {@const planMsg = [...g.messages]
          .reverse()
          .find((m) => !!m.planReply && isFinalAssistantMessage(m))}
        {@const viewPlanId = planMsg?.planId}
        {@const canViewPlan = !!viewPlanId && $planArchiveIds.has(viewPlanId)}
        {@const planPreview = planMsg
          ? planCardPreview(viewPlanId, planMsg.content, $planArchiveIds)
          : ''}
        {@const pendingQuestions = $planState?.questions ?? []}
        {@const showPlanQuestions =
          !g.unfinished &&
          !attachStream &&
          !!planMsg &&
          gi === lastAnswerGroupIndex &&
          pendingQuestions.length > 0 &&
          !!onSubmitPlanQuestions}
        {@const showPlanReady =
          !textItems.length &&
          !streamText.length &&
          !!planMsg &&
          !pendingQuestions.length &&
          (($planState?.tasks?.length ?? 0) > 0 ||
            $planState?.status === 'ready' ||
            canViewPlan ||
            !!viewPlanId)}
        {@const showExploreDone =
          !g.unfinished &&
          !attachStream &&
          !textItems.length &&
          !streamText.length &&
          !showPlanReady &&
          !showPlanQuestions &&
          isExploreOnlyActivity(groups)}
        {#if shouldRenderAnswerCard({
          unfinished: !!g.unfinished,
          errorAfterTurn,
          hideLive: hideLiveUnfinished,
          messageCount: g.messages.length,
          textCount: textItems.length,
          streamTextCount: streamText.length,
          showActivity: showActivityToggle,
          showPlanReady,
          showPlanQuestions,
          canViewPlan,
        })}
          <div class="msg assistant final" class:has-activity-toggle={showActivityToggle}>
            {#if showActivityToggle}
              <button
                class="icon msg-ctx-btn"
                class:active={activityOpen}
                type="button"
                title={$t('chat.activity.modelActions')}
                aria-label={$t('chat.activity.modelActions')}
                aria-pressed={activityOpen}
                onclick={() => toggleActivity(activityKey, activityDefault)}
              >
                <CodeXml size={14} />
              </button>
            {/if}
            <div class="role">{g.unfinished ? $t('chat.role.steps') : $t('chat.role.answer')}</div>
            {#if activityOpen && showActivityToggle}
              {@render activityGroupList(
                groups,
                turnIdOf(g.messages),
                activityKey,
                !!g.unfinished || (gi === lastAnswerGroupIndex && !busy),
                keepTurnHistory,
                stepThoughts,
              )}
            {/if}
            {#each textItems as item (item.key)}
              <div class="body" class:final-body={!!item.finalBody}>
                <ChatMessage
                  role="assistant"
                  text={item.body}
                  onOpenFile={openPath}
                  onPickAnswer={canPickAnswer && item.finalBody ? pickAnswer : undefined}
                  answersDisabled={busy || stopCooldown}
                />
              </div>
            {/each}
            {#if showPlanReady}
              <div class="body final-body">
                <ChatMessage
                  role="assistant"
                  text={planPreview ? $t('chat.plan.composedWith', { preview: planPreview }) : $t('chat.plan.composed')}
                />
              </div>
            {/if}
            {#if showPlanQuestions}
              <div class="body final-body">
                <PlanQuestionsForm
                  questions={pendingQuestions}
                  disabled={busy || stopCooldown}
                  onSubmit={(answers) => onSubmitPlanQuestions?.(answers)}
                />
              </div>
            {/if}
            {#if canViewPlan && viewPlanId}
              <div class="plan-view-actions">
                <button
                  class="btn btn-sm btn-ghost"
                  type="button"
                  onclick={() => openPlan(viewPlanId)}
                >
                  {$t('chat.plan.view')}
                </button>
              </div>
            {/if}
            {#if showExploreDone}
              <div class="body final-body">
                <ChatMessage role="assistant" text={$t('chat.explore.done')} />
              </div>
            {/if}
            {#each streamText as seg, i (`stream:${i}`)}
              <div class="body final-body">
                <ChatMessage
                  role="assistant"
                  text={seg.body}
                  complete={false}
                  onOpenFile={openPath}
                  onPickAnswer={canPickAnswer ? pickAnswer : undefined}
                  answersDisabled
                />
              </div>
            {/each}
          {#if timeLabel}
            <div class="msg-meta">
              <span title={meta ? formatMsgTimeTitle(meta.createdAt) : undefined}>{timeLabel}</span>
              <button
                class="icon"
                type="button"
                title={$t('chat.action.copy')}
                aria-label={$t('chat.action.copy')}
                onclick={() => void copyAnswerGroup(g)}
              >
                <Copy size={14} />
              </button>
            </div>
          {/if}
          </div>
        {/if}
      {:else}
        {@const m = g.message}
        {#if m.role === 'error'}
          {@const timeLabel = formatMsgTime(m.createdAt)}
          {@const needsLogin = m.errorAction === 'login'}
          {@const needsPay = m.errorAction === 'pay'}
          {@const canContinue = !!m.stepLimit}
          {@const canRetry =
            !needsLogin &&
            !canContinue &&
            (isProviderHttpErrorStatus(m.errorStatus) || !!m.errorRetryable)}
          {#if needsLogin}
            <ChatPaywallMessage
              content={m.content}
              createdAt={m.createdAt}
              traceId={m.errorTraceId}
            />
          {:else}
            <div class="msg error" role="alert">
              <div class="role">{$t('chat.role.error')}</div>
              {#if providerChatErrorShowsCode(m)}
                <div class="error-code">{errorCodeLine(m.errorTraceId)}</div>
              {/if}
              <div class="body error-body">{m.content}</div>
              {#if isPersonalDataChatError(m)}
                <div class="error-actions">
                  <button
                    class="btn btn-sm"
                    type="button"
                    disabled={personalDataBusy}
                    onclick={() => void showPersonalDataFiles(m.id)}
                  >
                    {$t('chat.error.showPersonalData')}
                  </button>
                </div>
              {/if}
              {#if needsPay && $productFeatures.payments}
                <div class="error-actions">
                  <button
                    class="btn btn-sm"
                    type="button"
                    onclick={() => openPaymentsPage()}
                  >
                    {$t('chat.error.topUp')}
                  </button>
                </div>
              {/if}
              {#if canContinue || canRetry}
                <div class="error-actions">
                  <button
                    class="btn btn-sm"
                    type="button"
                    disabled={busy || stopCooldown}
                    onclick={() => void retryError(m.id)}
                  >
                    {$t(canContinue ? 'chat.error.continue' : 'chat.error.retry')}
                  </button>
                </div>
              {/if}
              {#if timeLabel}
                <div class="msg-meta">
                  <span title={formatMsgTimeTitle(m.createdAt)}>{timeLabel}</span>
                  <button
                    class="icon"
                    type="button"
                    title={$t('chat.action.copy')}
                    aria-label={$t('chat.action.copy')}
                    onclick={() => void copyMessage(m)}
                  >
                    <Copy size={14} />
                  </button>
                </div>
              {/if}
            </div>
          {/if}
        {:else if m.role === 'assistant'}
          {@const errorAfter = errorFollowsDisplaySingle(displayGroups, gi)}
          {@const segs = visibleSegments(m.content, !!m.planReply && !errorAfter)}
          {@const texts = textSegments(segs)}
          {@const groups = buildActivityGroups(
            activityItemsForDisplay(
              buildAnswerDisplayItems(messageWithFollowingTools(m), () => segs),
              messageWithFollowingTools(m),
            ),
          )}
          {@const timeLabel = formatMsgTime(m.createdAt)}
          {@const soloThoughts = segs.flatMap((seg) =>
            seg.kind === 'thought' && seg.body.trim() ? [seg.body.trim()] : [],
          )}
          {@const showActivityToggle =
            (groups.length > 0 || soloThoughts.length > 0) &&
            (!liveTurnIds.has(m.id) || errorAfter || errorEndedTurn)}
          {@const activityDefault = soloThoughts.length > 0 || groups.length > 0}
          {@const activityOpen = activitySectionOpen(m.id, activityDefault)}
          {#if shouldRenderAssistantSingle({
            textCount: texts.length,
            thoughtCount: soloThoughts.length,
            groupCount: groups.length,
            errorAfter: errorAfter || errorEndedTurn,
            content: m.content,
          })}
            <div class="msg assistant" class:has-activity-toggle={showActivityToggle}>
              {#if showActivityToggle}
                <button
                  class="icon msg-ctx-btn"
                  class:active={activityOpen}
                  type="button"
                  title={$t('chat.activity.modelActions')}
                  aria-label={$t('chat.activity.modelActions')}
                  aria-pressed={activityOpen}
                  onclick={() => toggleActivity(m.id, activityDefault)}
                >
                  <CodeXml size={14} />
                </button>
              {/if}
              <div class="role">{$t('chat.role.coder')}</div>
              {#if activityOpen && showActivityToggle}
                {@render activityGroupList(
                  groups,
                  m.agentTurnId ?? '',
                  m.id,
                  activityDefault,
                  errorAfter || errorEndedTurn,
                  soloThoughts,
                )}
              {/if}
              {#each texts as seg, i (i)}
                <div class="body">
                  <ChatMessage
                    role="assistant"
                    text={seg.body}
                    onOpenFile={openPath}
                    onPickAnswer={
                      canPickAnswer && isFinalAssistantMessage(m) ? pickAnswer : undefined
                    }
                    answersDisabled={busy || stopCooldown}
                  />
                </div>
              {/each}
              {#if !texts.length && !soloThoughts.length && !groups.length && (errorAfter || errorEndedTurn) && m.content.trim()}
                <div class="body">
                  <ChatMessage role="assistant" text={m.content} onOpenFile={openPath} />
                </div>
              {/if}
              {#if timeLabel}
                <div class="msg-meta">
                  <span title={formatMsgTimeTitle(m.createdAt)}>{timeLabel}</span>
                  <button
                    class="icon"
                    type="button"
                    title={$t('chat.action.copy')}
                    aria-label={$t('chat.action.copy')}
                    onclick={() => void copyMessage(m)}
                  >
                    <Copy size={14} />
                  </button>
                </div>
              {/if}
            </div>
          {/if}
        {:else if m.role === 'tool' && !isInternalToolMessage(m) && (!liveTurnIds.has(m.id) || errorEndedTurn) && !toolCoveredByAssistantFallback(gi)}
          {@const errorAfter = errorFollowsDisplaySingle(displayGroups, gi) || errorEndedTurn}
          {@const toolGroups = buildActivityGroups(
            activityItemsForDisplay(buildAnswerDisplayItems([m], () => []), [m]),
          )}
          {@const hideRejectedCommand =
            m.toolName === 'run_command' && commandRejectedBeforeRun(m.content)}
          {#if !hideRejectedCommand && shouldRenderToolSingle({ groupCount: toolGroups.length, errorAfter, message: m })}
            <div class="msg assistant">
              <div class="role">{$t('chat.role.steps')}</div>
              {#if toolGroups.length}
                {@render activityGroupList(
                  toolGroups,
                  m.agentTurnId ?? '',
                  m.id,
                  true,
                  true,
                )}
              {:else}
                {@const ToolIcon = actionIcon(m.toolName ?? '')}
                <ChatActivityBubble
                  title={toolLabel(m.toolName, m.content)}
                  titleHint={m.content}
                  code={m.content}
                  canExpand={needsBubbleExpand([m.content])}
                  icon={ToolIcon}
                  iconTitle={toolLabel(m.toolName, m.content)}
                />
              {/if}
            </div>
          {/if}
        {:else if m.role === 'user'}
          {@const timeLabel = formatMsgTime(m.createdAt)}
          {@const canResend = interactive && !!onRetryUser && isRetryableUserTurn(messages, m.id)}
          <div class="msg user">
            {#if m.contextItems?.length || m.indexPaths?.length}
              <button
                class="icon msg-ctx-btn"
                type="button"
                title={$t('chat.context.sent')}
                aria-expanded={expandedContextId === m.id}
                onclick={() => toggleContext(m.id)}
              >
                <Braces size={14} />
              </button>
            {/if}
            <div class="role">{$t('chat.role.you')}</div>
            {#if expandedContextId === m.id && (m.contextItems?.length || m.indexPaths?.length)}
              <div class="ctx-badges">
                {#each m.contextItems ?? [] as item, i (`${item.kind}:${item.path}:${i}`)}
                  <span
                    class="ctx-badge"
                    class:warn={hasContextWarn(item)}
                    class:ignored={item.status === 'ignored'}
                    title={contextItemTitle(item)}
                    role={item.kind === 'tree' ? undefined : 'link'}
                    tabindex={item.kind === 'tree' ? undefined : 0}
                    onclick={() => openContextItem(item)}
                    onkeydown={(e) => {
                      if (item.kind === 'tree') return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openContextItem(item);
                      }
                    }}
                  >
                    {#if hasContextWarn(item)}
                      <span class="ctx-warn-icon"><AlertTriangle size={11} /></span>
                    {/if}
                    {contextItemLabel(item)}
                  </span>
                {/each}
                {#each m.indexPaths ?? [] as path, i (`index:${path}:${i}`)}
                  {@const base = path.split('/').pop() ?? path}
                  <span
                    class="ctx-badge index"
                    title={$t('chat.context.foundByIndex', { path })}
                    role="link"
                    tabindex={0}
                    onclick={() => openPath(path)}
                    onkeydown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openPath(path);
                      }
                    }}
                  >
                    {base}
                  </span>
                {/each}
              </div>
            {/if}
            <div class="body">
              <ChatMessage
                role="user"
                text={m.displayContent ?? stripCodeIndexBlocks(m.content)}
                parts={m.parts}
                onOpenFile={openPath}
              />
            </div>
            {#if m.imageCaption}
              <details class="activity-group">
                <summary>{$t('chat.vision.caption')}</summary>
                <pre class="vision-caption">{m.imageCaption}</pre>
              </details>
            {/if}
            {#if timeLabel || canResend}
              <div class="msg-meta">
                {#if timeLabel}
                  <span title={formatMsgTimeTitle(m.createdAt)}>{timeLabel}</span>
                {/if}
                {#if canResend}
                  <button
                    class="icon"
                    type="button"
                    title={$t('chat.action.retry')}
                    aria-label={$t('chat.action.retry')}
                    disabled={busy || stopCooldown}
                    onclick={() => onRetryUser?.(m.id)}
                  >
                    <RotateCcw size={14} />
                  </button>
                {/if}
                {#if timeLabel}
                  <button
                    class="icon"
                    type="button"
                    title={$t('chat.action.copy')}
                    aria-label={$t('chat.action.copy')}
                    onclick={() => void copyMessage(m)}
                  >
                    <Copy size={14} />
                  </button>
                {/if}
              </div>
            {/if}
          </div>
          {#if $pendingIndexSearch[m.id]}
            <div class="phase-chip index-search" role="status" aria-live="polite">
              <span class="phase-dot" aria-hidden="true"></span>
              <span class="phase-text">{$t('chat.phase.thinking')}</span>
            </div>
          {/if}
        {/if}
      {/if}
    {/each}
    {#if streaming && !streamMergedIntoAnswer}
      {@const final = hasDoneTag(streaming)}
      {@const texts = textSegments(
        answerVisibleSegments(streaming, mode === 'plan', final),
      )}
      {#if texts.length}
        <div class="msg assistant" class:final>
          <div class="role">{final ? $t('chat.role.answer') : $t('chat.role.coder')}</div>
          {#each texts as seg, i (i)}
            <div class="body" class:final-body={final}>
              <ChatMessage
                role="assistant"
                text={seg.body}
                complete={false}
                onOpenFile={openPath}
                onPickAnswer={canPickAnswer ? pickAnswer : undefined}
                answersDisabled
              />
            </div>
          {/each}
        </div>
      {/if}
    {/if}
    {#if busy && liveGroups.length}
      {@render activityGroupList(liveGroups, turnIdOf(liveTurnMessages), 'live', true)}
    {/if}
    {#if shownPhase || (busy && activityLine)}
      <div class="msg assistant phase-msg" data-phase={shownPhase?.phase ?? 'thinking'}>
        <div class="role">{$t('chat.role.coder')}</div>
        {#if shownPhase}
          <div class="phase-chip" aria-live="polite">
            <span class="phase-dot" aria-hidden="true"></span>
            <span class="phase-text">{phaseLabel(shownPhase)}</span>
          </div>
        {/if}
        {#if activityLine}
          <div class="phase-detail">{activityLine}</div>
        {/if}
      </div>
    {/if}
</div>

<style>

  .transcript {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
    min-width: 0;
  }

  .icon {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    display: inline-flex;
    padding: 0.2rem;
    cursor: pointer;
  }

  .icon.active {
    color: var(--fg);
  }

  .icon:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .msg {
    min-width: 0;
    max-width: 100%;
    padding: 0.65rem 0.75rem;
    border-radius: 0;
    background: var(--bg);
    border: 0;
    border-bottom: 1px solid var(--border);
    position: relative;
  }

  .msg.user {
    background: var(--accent-muted);
  }

  .msg.error {
    border-bottom-color: color-mix(in srgb, var(--danger) 45%, var(--border));
    background: color-mix(in srgb, var(--bg) 85%, var(--danger));
  }

  .msg.error .role {
    color: var(--danger);
  }

  .phase-msg {
    background: color-mix(in srgb, var(--bg) 92%, var(--accent-muted));
  }

  .phase-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.88rem;
    color: var(--fg-muted);
    line-height: 1.45;
  }

  .phase-chip.index-search {
    margin-top: 0.45rem;
  }

  .phase-dot {
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 50%;
    background: var(--accent, #3b82f6);
    flex-shrink: 0;
    animation: phase-pulse 1.2s ease-in-out infinite;
  }

  .phase-msg[data-phase='reasoning'] .phase-dot {
    background: color-mix(in srgb, var(--accent, #3b82f6) 70%, #a855f7);
  }

  .phase-msg[data-phase='generating'] .phase-dot {
    background: color-mix(in srgb, var(--accent, #3b82f6) 60%, #22c55e);
  }

  .phase-text {
    min-width: 0;
  }

  .phase-detail {
    margin-top: 0.2rem;
    max-width: 100%;
    overflow: hidden;
    color: var(--fg-muted);
    font-size: 0.8rem;
    line-height: 1.35;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .msg.has-activity-toggle {
    padding-right: 2.1rem;
  }

  .activity-groups {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    margin: 0.15rem 0 0.45rem;
  }

  .activity-group {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.3rem 0.55rem;
    background: color-mix(in srgb, var(--bg) 92%, var(--accent-muted));
    color: var(--fg-muted);
    font-size: 0.82rem;
  }

  .activity-group > summary {
    cursor: pointer;
    font-weight: 500;
  }

  .plan-thought {
    margin: 0.35rem 0 0.15rem;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .vision-caption {
    margin: 0.35rem 0 0.15rem;
    white-space: pre-wrap;
    word-break: break-word;
    font: inherit;
  }

  @keyframes phase-pulse {
    0%,
    100% {
      opacity: 0.35;
      transform: scale(0.85);
    }
    50% {
      opacity: 1;
      transform: scale(1.15);
    }
  }

  .error-code {
    margin-bottom: 0.35rem;
    font-size: 0.78rem;
    line-height: 1.4;
    color: var(--fg-muted);
    word-break: break-all;
  }

  .error-body {
    white-space: pre-wrap;
    color: color-mix(in srgb, var(--danger) 70%, var(--fg));
    font-size: 0.88rem;
    line-height: 1.45;
    max-width: 100%;
    min-width: 0;
    overflow-x: hidden;
    overflow-wrap: anywhere;
  }

  .plan-view-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-top: 0.35rem;
  }

  .error-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    margin-top: 0.55rem;
  }

  .msg-meta {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.35rem;
    margin-top: 0.4rem;
    font-size: 0.7rem;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }

  .msg-ctx-btn {
    position: absolute;
    top: 0.45rem;
    right: 0.5rem;
  }

  .ctx-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin: 0.15rem 0 0.45rem;
    padding-right: 1.5rem;
  }

  .ctx-badge {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 0.05rem 0.4rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: color-mix(in srgb, var(--bg) 70%, var(--accent-muted));
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: 0.72rem;
    line-height: 1.4;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }

  .ctx-badge:hover {
    border-color: var(--accent);
  }

  .ctx-badge.warn {
    border-color: color-mix(in srgb, #c9a227 55%, var(--border));
    color: color-mix(in srgb, #c9a227 80%, var(--fg));
  }

  .ctx-badge.ignored {
    opacity: 0.65;
    text-decoration: line-through;
  }

  :global(.ctx-warn-icon) {
    flex-shrink: 0;
    display: inline-flex;
  }

  .msg.final {
    border-bottom-color: color-mix(in srgb, var(--accent) 45%, var(--border));
    background: color-mix(in srgb, var(--bg) 70%, var(--accent-muted));
  }

  .role {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-muted);
    margin-bottom: 0.3rem;
  }

  .body {
    font-size: 0.9rem;
    line-height: 1.45;
    max-width: 100%;
    min-width: 0;
  }

  .body.final-body {
    font-size: 0.95rem;
    color: var(--fg);
    margin-top: 0.35rem;
  }

  .file-action-row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .file-action-row.flat {
    margin: 0.15rem -0.25rem 0;
    padding: 0.12rem 0.25rem;
    border-radius: 4px;
    gap: 0.4rem;
  }

  .file-action-row.flat:hover {
    background: color-mix(in srgb, var(--fg) 8%, transparent);
  }

  .action-icon {
    flex-shrink: 0;
    display: inline-flex;
    color: var(--fg-muted);
  }

  .action-path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    direction: rtl;
    text-align: left;
    unicode-bidi: plaintext;
  }

  .action-path.plain {
    color: var(--fg-muted);
    text-decoration: none;
    cursor: default;
  }
</style>
