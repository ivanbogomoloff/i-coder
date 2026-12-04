<script lang="ts">
  import {
    messages,
    chatMode,
    modelRequest,
    models,
    activeModelId,
    activeModel,
    ui,
    workspaceName,
    clearMessages,
    agentStreamPhase,
    chatHistoryLimit,
  } from '../lib/stores/app';
  import { chatComposer, type ChatMention } from '../lib/stores/composer';
  import { treeStore, treeExpandedStore, getWorkspace, gitignoreStore, projectRulesStore, fsStore, revealTreePath } from '../lib/fs/store';
  import {
    getActiveFilePath,
    getActiveFilePaths,
    getAllFileTabPaths,
    openFileTab,
    openFiles,
    showTab,
  } from '../lib/fs/editor';
  import { focusMentionText } from '../lib/git/chat-focus';
  import { onMount, tick } from 'svelte';
  import { intlLocale, locale, t } from '../lib/i18n';
  import { runAgent, stopAgent, stopSession, retryAfterError } from '../lib/agent/loop';
  import { isLightIdeTheme, normalizeIdeTheme } from '../lib/appearance';
  import { applyFindMarks, clearFindMarks, collectFindText, findTextRanges, revealFindMark } from '../lib/dom-find';
  import { stripCodeIndexBlocks } from '../lib/agent/code-index-block';
  import { openSessionDbQuery } from '../lib/db/agent-run';
  import { workspaceRootOf } from '../lib/fs/preview';
  import { isDesktop } from '../lib/platform/detect';
  import { openTerminal, writeTerminal } from '../lib/terminal/sessions';
  import { terminalApprovals } from '../lib/terminal/approvals';
  import TerminalApprovalCard from './TerminalApprovalCard.svelte';
  import { pendingIndexSearch } from '../lib/stores/index-search';
import {
  activeChatSessionId,
  activeSessionId,
  chatSessions,
  closeChatSession,
  closeOtherChatSessions,
  createChatSession,
  openArchivedChatSession,
  openChatRequest,
  readSessionRequest,
  readSessionTokenUsage,
  rememberSessionDraft,
  resetSessionTokenUsage,
  sessionDraft,
  sessionRunOf,
  sessionRuns,
  sessionTitle,
  switchChatSession,
  writeSessionConflictResolve,
  writeSessionDbClient,
  writeSessionHttpClient,
  writeSessionMode,
  writeSessionRequest,
  writeSessionPinnedSkills,
  writeSessionTitle,
} from '../lib/stores/chat-sessions';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
  // import { maskData } from '../lib/llm/client-data-masker';
  import { authState } from '../lib/stores/auth';
  import { chatArchive, type ChatArchiveEntry } from '../lib/stores/chat-archive';
  import type { SessionTokenUsage } from '../lib/types';
  import {
    planState,
    focusExistingPlanTab,
    openArchivedPlan,
    setPlanStatus,
  } from '../lib/stores/plan';
  import { getArchivedPlan, planArchiveIds } from '../lib/stores/plan-archive';
  import { extractPlanMarkdown, planChatPreview } from '../lib/agent/plan-checklist';
  import { planMentionBody } from '../lib/plan/mention';
  import {
    parseDisplaySegments,
    formatActionXml,
    dbQueryText,
    searchQueryLabel,
    hasDoneTag,
    segmentsForFinalReply,
    type DisplaySegment,
  } from '../lib/agent/display-segments';
  import {
    formatHistoryFromGroups,
    groupMessagesForDisplay,
    isFinalAssistantMessage,
    type DisplayGroup,
  } from '../lib/agent/chat-groups';
  import { buildAnswerDisplayItems, type AnswerDisplayItem } from '../lib/agent/answer-display';
  import { agentTurnDiff } from '../lib/agent/agent-review';
  import { openAgentDiff } from '../lib/git/diff-tab';
  import {
    buildActivityGroups,
    countModeSwitches,
    isExploreOnlyActivity,
    latestActivityStatus,
    modeSwitchParts,
    switchModeStatus,
    type ActivityGroup,
    type ModeSwitchCounts,
  } from '../lib/agent/activity-groups';
  import type { AttachedFile, OpenFileRef, ProjectRuleSnippet } from '../lib/agent/system-prompt';
  import { loadContextMdBlocks, selectRulesForContext } from '../lib/llm/project-rules';
  import {
    estimateChatContextBreakdown,
    estimateChatContextTokens,
    estimateHistoryTokenStats,
    estimateTokens,
    formatProjectStructure,
    formatTokenCount,
    prepareFilesForEstimate,
    resolveContextWindow,
    selectOpenFileRefs,
    type ContextBreakdownSection,
    type HistoryTokenSlice,
    type HistoryTokenStats,
  } from '../lib/llm/context';
  import { HTTP_MENTION_MAX_CHARS } from '../lib/http-client/response-mention';
  import {
    isProviderHttpErrorStatus,
    providerChatErrorShowsCode,
  } from '../lib/llm/client';
  import type { StreamPhase } from '../lib/llm/icoder-stream';
  import {
    AlertTriangle,
    ArrowRightLeft,
    Braces,
    ChevronDown,
    ChevronUp,
    CircleHelp,
    CodeXml,
    Copy,
    File,
    FileText,
    GitCompare,
    Folder,
    MoreHorizontal,
    PanelRightClose,
    Pencil,
    Plus,
    Search,
    Send,
    Square,
    Terminal,
    Clock,
    Repeat,
    Trash2,
    X,
  } from 'lucide-svelte';
  import { createDropdownMenu, melt } from '@melt-ui/svelte';
  import { MODEL_REQUEST_PRESET_OPTIONS, selectModelRequestPreset } from '../lib/llm/model-request';
  import PillSelect from './PillSelect.svelte';
  import ModelRequestSettings from './ModelRequestSettings.svelte';
  import SkillsPopover from './SkillsPopover.svelte';
  import { createSkillPrompt, skillInstruction } from '../lib/skills/catalog';
  import { get } from 'svelte/store';
  import type { ChatMessage as ChatMsg, ChatMode, ContextItem, UserMessagePart } from '../lib/types';
  import { openBrowserTab } from '../lib/browser/tab';
  import { installBrowserSessionCleanup } from '../lib/browser/sessions';
  import { modelReplyLanguage } from '../lib/types';
  import {
    apiKeyTokenBalance,
    formatIcoderTokenBalanceLabel,
    isIcoderApiModel,
    resolveIcoderTokenBalance,
    shouldShowIcoderTokenBalance,
  } from '../lib/llm/icoder-balance';
  import { productFeatures } from '../lib/product/features';
  import { openPaymentsPage } from '../lib/payments/open';
  import { assessPromptQuality } from '../lib/llm/prompt-quality';
  import { firstProxyPersonalDataLine } from '../lib/llm/client-data-masker';
  import {
    isPersonalDataChatError,
    personalDataCandidatePaths,
    PERSONAL_DATA_FILE_CAP,
    takePersonalDataHits,
  } from '../lib/llm/personal-data-files';
  import { revealEditorLine } from '../lib/editor/reveal';
  import { isVisionImagePath } from '../lib/llm/vision-images';
  import { formatAskAnswersForCopy } from '../lib/chat/answer-options';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import ChatMessage from './ChatMessage.svelte';
  import ChatInput from './ChatInput.svelte';
  import ChatPaywallMessage from './ChatPaywallMessage.svelte';
  import Dialog from './Dialog.svelte';

  installBrowserSessionCleanup();

  let {
    onConfirm,
    onOpenFile,
    onToast,
    onTogglePanel,
  }: {
    onConfirm: (msg: string) => Promise<boolean>;
    onOpenFile: (path: string) => void;
    onToast: ToastHandler;
    onTogglePanel?: () => void;
  } = $props();

  const activeRun = $derived(
    $sessionRuns[$activeChatSessionId] ?? {
      status: 'idle' as const,
      streaming: '',
      phase: null,
      toolLine: null,
      codeIndexBlock: null,
    },
  );
  const streaming = $derived(activeRun.streaming);
  const running = $derived(activeRun.status !== 'idle');

  let phaseWaitStartedAt = $state(0);
  let phaseWaitNow = $state(0);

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

  /** Gateway phase text is Russian. Known phrases follow the UI language; other labels stay as sent. */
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
  let promptRejectOpen = $state(false);
  let modeSwitchPulse = $state(false);
  let modeSwitchPulseTimer: ReturnType<typeof setTimeout> | null = null;
  let listEl: HTMLDivElement | undefined = $state();
  let listInnerEl: HTMLDivElement | undefined = $state();
  let historyFindOpen = $state(false);
  let historyFindQuery = $state('');
  let historyFindInputEl = $state<HTMLInputElement | null>(null);
  let historyFindIndex = $state(0);
  let historyFindCount = $state(0);
  let chatInput = $state<{
    getPayload: () => {
      text: string;
      mentions: import('../lib/stores/composer').ChatMention[];
      parts: import('../lib/types').UserMessagePart[];
    };
    clear: () => void;
    setDraft: (text: string) => void;
    insertMention: (mention: import('../lib/stores/composer').ChatMention) => void;
    focus: () => void;
    trySubmit: () => void | Promise<void>;
  } | null>(null);
  let attachedForEstimate = $state<AttachedFile[]>([]);
  let openForEstimate = $state<OpenFileRef[]>([]);
  let projectRulesForEstimate = $state<ProjectRuleSnippet[]>([]);
  /** Message id whose context badges are expanded. */
  let expandedContextId = $state<string | null>(null);

  type ContextHelpContent = {
    title: string;
    intro: string;
    sections: { title: string; body: string }[];
    tip: { title: string; body: string };
  };
  let contextHelp = $state<ContextHelpContent | null>(null);
  let contextHelpLoading = $state(false);
  let contextHelpError = $state(false);
  let contextHelpFetchStarted = false;
  let helpOpen = $state(false);
  let helpEl: HTMLSpanElement | undefined = $state();
  let helpMaxHeight = $state('min(70vh, 420px)');

  type TokenStatsSnapshot = {
    contextWindow: number;
    total: number;
    sections: ContextBreakdownSection[];
    history: HistoryTokenStats;
    arcs: (HistoryTokenSlice & { offset: number; color: string })[];
    replyAvgMs: number | null;
    replyTotalMs: number | null;
    replyTps: number | null;
    switches: ModeSwitchCounts;
    spent: SessionTokenUsage | null;
  };
  let statsOpen = $state(false);
  let statsDetailsOpen = $state(false);
  let archiveOpen = $state(false);
  let archiveEl = $state<HTMLDivElement | null>(null);
  let statsSnapshot = $state<TokenStatsSnapshot | null>(null);
  let statsEl: HTMLSpanElement | undefined = $state();
  let statsMaxHeight = $state('min(70vh, 420px)');
  let clearConfirmOpen = $state(false);
  let closeConfirmOpen = $state(false);
  let closeMode = $state<'one' | 'others'>('one');
  let closeTargetId = $state<string | null>(null);
  let closeSessionEl = $state<HTMLElement | null>(null);
  let sessionMenuOpen = $state(false);
  let sessionMenuX = $state(0);
  let sessionMenuY = $state(0);
  let sessionMenuId = $state<string | null>(null);
  let sessionMenuEl = $state<HTMLElement | null>(null);
  let renamingId = $state<string | null>(null);
  let renameValue = $state('');
  let renameInputEl = $state<HTMLInputElement | null>(null);
  let closePopoverEl = $state<HTMLElement | null>(null);
  let sessionBarEl = $state<HTMLElement | null>(null);
  let closePopoverTop = $state(0);
  let closePopoverLeft = $state(0);
  let clearWideEl: HTMLSpanElement | undefined = $state();
  let clearCompactEl: HTMLSpanElement | undefined = $state();

  async function loadContextHelp() {
    if (contextHelp || contextHelpFetchStarted) return;
    contextHelpFetchStarted = true;
    contextHelpLoading = true;
    contextHelpError = false;
    try {
      const res = await fetch('/context-help.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      contextHelp = (await res.json()) as ContextHelpContent;
    } catch {
      contextHelpError = true;
      contextHelpFetchStarted = false;
    } finally {
      contextHelpLoading = false;
    }
  }

  function updateHelpMaxHeight() {
    const btn = helpEl?.querySelector('.context-help-btn');
    const chat = helpEl?.closest('.chat');
    if (!(btn instanceof HTMLElement) || !(chat instanceof HTMLElement)) {
      helpMaxHeight = 'min(70vh, 420px)';
      return;
    }
    const gap = 8;
    const available = chat.getBoundingClientRect().bottom - btn.getBoundingClientRect().bottom - gap;
    const capped = Math.max(120, Math.min(420, available));
    helpMaxHeight = `${capped}px`;
  }

  function toggleHelp(e?: MouseEvent) {
    e?.stopPropagation();
    if (helpOpen) {
      helpOpen = false;
      return;
    }
    updateHelpMaxHeight();
    helpOpen = true;
    void loadContextHelp();
  }

  function closeHelp() {
    helpOpen = false;
  }

  $effect(() => {
    if (!helpOpen) return;
    updateHelpMaxHeight();
    const onPointerDown = (ev: PointerEvent) => {
      const t = ev.target;
      if (t instanceof Node && helpEl?.contains(t)) return;
      closeHelp();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeHelp();
    };
    const onResize = () => updateHelpMaxHeight();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  });

  const BOTTOM_SLACK = 48;
  const scrollBySession = new Map<string, number>();
  let seenSession = '';
  let pinBottom = true;
  let applyingScroll = false;
  let restoringScroll = false;
  let scrollApplyGen = 0;

  function distanceFromBottom(el: HTMLElement): number {
    return el.scrollHeight - el.scrollTop - el.clientHeight;
  }

  /** Снять позицию, пока в списке ещё текущая сессия. */
  function snapshotScroll() {
    const id = activeSessionId();
    if (!listEl || !id || listEl.clientHeight === 0) return;
    scrollBySession.set(id, listEl.scrollTop);
  }

  function onListScroll() {
    if (!listEl || listEl.clientHeight === 0) return;
    const id = activeSessionId();
    if (!id || id !== seenSession) return;
    if (applyingScroll || restoringScroll) return;
    scrollBySession.set(id, listEl.scrollTop);
    pinBottom = distanceFromBottom(listEl) <= BOTTOM_SLACK;
  }

  function onListWheel(e: WheelEvent) {
    if (e.deltaY < 0 && listEl && listEl.scrollTop > 0) pinBottom = false;
  }

  /** Прижать низ списка. Флаг программного скролла снимается кадром позже, чтобы событие scroll не отцепило прилипание. */
  function followBottom(gen: number) {
    if (!listEl || gen !== scrollApplyGen) return;
    if (!pinBottom || restoringScroll) {
      applyingScroll = false;
      return;
    }
    applyingScroll = true;
    listEl.scrollTop = listEl.scrollHeight;
    requestAnimationFrame(() => {
      if (!listEl || gen !== scrollApplyGen) return;
      if (pinBottom && !restoringScroll) listEl.scrollTop = listEl.scrollHeight;
      requestAnimationFrame(() => {
        if (gen === scrollApplyGen) applyingScroll = false;
      });
    });
  }

  $effect(() => {
    const mentions = $chatComposer.mentions;
    const planMarkdown = $planState?.markdown ?? '';
    const files = $openFiles;
    const tabs = getAllFileTabPaths($ui);
    const gi = $gitignoreStore;
    const rulesIndex = $projectRulesStore;
    const activeForRules = getActiveFilePath($ui);
    const ru = modelReplyLanguage($activeModel) !== 'en';
    let cancelled = false;
    (async () => {
      const fs = getWorkspace();
      const mentionFiles: {
        path: string;
        content: string;
        startLine?: number;
        endLine?: number;
        focus?: 'compare' | 'diff' | 'conflict' | 'http' | 'plan';
        charLimit?: number;
      }[] = [];
      if (mentions.length) {
        for (const m of mentions) {
          if (m.kind === 'diff' || m.kind === 'compare' || m.kind === 'conflict') {
            try {
              const text = await focusMentionText(m, ru);
              if (text) {
                mentionFiles.push({ path: m.path, content: text, focus: m.kind });
              }
            } catch {
              /* skip */
            }
            continue;
          }
          if (m.kind === 'plan') {
            const content = planMentionBody(m, planMarkdown);
            if (content.trim()) {
              mentionFiles.push({
                path: m.path,
                content,
                startLine: m.startLine,
                endLine: m.endLine,
                focus: 'plan',
              });
            }
            continue;
          }
          if (m.kind === 'http') {
            mentionFiles.push({
              path: m.path,
              content: m.text ?? '',
              focus: 'http',
              charLimit: HTTP_MENTION_MAX_CHARS + 100,
            });
            continue;
          }
          if (!fs) continue;
          try {
            if ((await fs.entryKind(m.path)) !== 'file') continue;
            const content =
              m.startLine != null && m.endLine != null
                ? await fs.readFile(m.path, m.startLine, m.endLine)
                : await fs.readFile(m.path);
            mentionFiles.push({
              path: m.path,
              content,
              startLine: m.startLine,
              endLine: m.endLine,
            });
          } catch {
            /* skip */
          }
        }
      }
      if (cancelled) return;
      attachedForEstimate = prepareFilesForEstimate(mentionFiles, { ru, gitignore: gi });
      const claimed = new Set(mentionFiles.map((f) => f.path));
      openForEstimate = selectOpenFileRefs({
        openFiles: files,
        openTabPaths: tabs,
        claimed,
        gitignore: gi,
      });
      const mentionPaths = mentions.map((m) => m.path);
      const selected = selectRulesForContext(rulesIndex, {
        activeFile: activeForRules,
        mentionPaths,
      });
      const contextMd = fs
        ? await loadContextMdBlocks(fs, [activeForRules, ...mentionPaths])
        : [];
      if (cancelled) return;
      projectRulesForEstimate = [...selected, ...contextMd];
    })();
    return () => {
      cancelled = true;
    };
  });

  const HISTORY_SLICE_COLORS = [
    '#6ea8fe',
    '#3dbe8a',
    '#e0a15a',
    '#e07a7a',
    '#b79cff',
    '#4db6c4',
    '#e0a0c8',
    '#9aa7b8',
  ];
  const historyRingRadius = 16;
  const historyRingLength = 2 * Math.PI * historyRingRadius;

  function attachedIndexBlock(): string | undefined {
    const block = activeRun.codeIndexBlock?.trim();
    if (!block || activeRun.status === 'idle') return undefined;
    return block;
  }

  function historyShareLabel(share: number, tokens: number): string {
    if (tokens <= 0) return '0%';
    const pct = share * 100;
    if (pct > 0 && pct < 1) return '<1%';
    return `${Math.round(pct)}%`;
  }

  function historyArcs(stats: HistoryTokenStats) {
    let cursor = 0;
    return stats.slices.map((slice, index) => {
      const arc = {
        ...slice,
        offset: cursor,
        color: HISTORY_SLICE_COLORS[index % HISTORY_SLICE_COLORS.length],
      };
      cursor += slice.share;
      return arc;
    });
  }

  const contextUsed = $derived.by(() => {
    const model = $activeModel;
    if (!model) return 0;
    const draft = running ? '' : $chatComposer.draftText;
    const msgs = streaming
      ? [...$messages, { role: 'assistant', content: streaming }]
      : $messages;
    const activeFile = getActiveFilePath($ui);
    const activeFiles = getActiveFilePaths($ui);
    return estimateChatContextTokens({
      provider: model.provider,
      mode: $chatMode,
      workspaceName: $workspaceName ?? 'project',
      rootPath: $fsStore && 'rootPath' in $fsStore && typeof $fsStore.rootPath === 'string' ? $fsStore.rootPath : undefined,
      projectStructure: formatProjectStructure($treeStore, {
        expanded: $treeExpandedStore,
        activeFile,
        activeFiles,
      }),
      activeFile,
      messages: msgs,
      draftText: draft,
      attachedFiles: attachedForEstimate,
      openFiles: openForEstimate,
      projectRules: projectRulesForEstimate,
      ru: modelReplyLanguage(model) !== 'en',
      codeIndexBlock: attachedIndexBlock(),
    });
  });

  const contextWindow = $derived(resolveContextWindow($activeModel));
  const contextRatio = $derived(contextWindow > 0 ? contextUsed / contextWindow : 0);
  const contextRingRadius = 7;
  const contextRingLength = 2 * Math.PI * contextRingRadius;
  const contextFill = $derived(Math.min(1, Math.max(0, contextRatio)));
  const contextLabel = $derived(
    !$activeModel
      ? $t('chat.model.none')
      : `~${formatTokenCount(contextUsed)} / ${formatTokenCount(contextWindow)}`,
  );
  const gatewayModel = $derived(isIcoderApiModel($activeModel));
  const showTokenBalance = $derived(
    gatewayModel || shouldShowIcoderTokenBalance($activeModel?.provider, $authState.status),
  );
  const tokenBalance = $derived(
    gatewayModel
      ? $apiKeyTokenBalance
      : resolveIcoderTokenBalance($activeModel?.provider, $authState.usage),
  );

  let balanceModelKey = '';
  $effect(() => {
    const model = $activeModel;
    const key = model
      ? `${model.id}\0${model.provider}\0${model.baseURL ?? ''}\0${model.modelId}`
      : '';
    if (key === balanceModelKey) return;
    balanceModelKey = key;
    apiKeyTokenBalance.set(null);
  });
  const tokenBalanceLabel = $derived(
    tokenBalance == null ? $t('chat.tokens.balancePending') : formatIcoderTokenBalanceLabel(tokenBalance),
  );

  function computeTokenStatsSnapshot(): TokenStatsSnapshot {
    const model = $activeModel;
    const draft = running ? '' : $chatComposer.draftText;
    const msgs = streaming
      ? [...$messages, { role: 'assistant', content: streaming }]
      : $messages;
    const activeFile = getActiveFilePath($ui);
    const activeFiles = getActiveFilePaths($ui);
    const breakdown = model
      ? estimateChatContextBreakdown({
          provider: model.provider,
          mode: $chatMode,
          workspaceName: $workspaceName ?? 'project',
          rootPath: $fsStore && 'rootPath' in $fsStore && typeof $fsStore.rootPath === 'string' ? $fsStore.rootPath : undefined,
          projectStructure: formatProjectStructure($treeStore, {
            expanded: $treeExpandedStore,
            activeFile,
            activeFiles,
          }),
          activeFile,
          messages: msgs,
          draftText: draft,
          attachedFiles: attachedForEstimate,
          openFiles: openForEstimate,
          projectRules: projectRulesForEstimate,
          ru: modelReplyLanguage(model) !== 'en',
          conflictResolve: conflictResolveSession,
          codeIndexBlock: attachedIndexBlock(),
        })
      : { total: 0, sections: [], messages: { outgoing: 0, incoming: 0, total: 0 } };
    const history = estimateHistoryTokenStats(msgs, { codeIndexBlock: attachedIndexBlock() });
    const pace = replyPaceOf(msgs);
    const switchSegments: DisplaySegment[] = [];
    for (const message of msgs) {
      if (message.role !== 'assistant' || !message.content) continue;
      switchSegments.push(...parseDisplaySegments(message.content));
    }
    return {
      contextWindow: resolveContextWindow(model),
      total: breakdown.total,
      sections: breakdown.sections,
      history,
      arcs: historyArcs(history),
      switches: countModeSwitches(switchSegments),
      spent: readSessionTokenUsage(activeSessionId()),
      ...pace,
    };
  }

  function exactTokenTitle(n: number): string {
    const formatted = Math.max(0, Math.round(n)).toLocaleString(intlLocale($locale));
    return $t('chat.tokens.exact', { n: formatted });
  }

  function cacheSaving(precached: number): number {
    return Math.floor(Math.max(0, precached) / 2);
  }

  function spentTotal(spent: SessionTokenUsage): number {
    return spent.hasBilling ? spent.billableTokens : spent.promptTokens + spent.completionTokens;
  }

  function replyPaceOf(msgs: { role: string; content: string; durationMs?: number; completionTokens?: number }[]): {
    replyAvgMs: number | null;
    replyTotalMs: number | null;
    replyTps: number | null;
  } {
    let count = 0;
    let totalMs = 0;
    let tokens = 0;
    for (const message of msgs) {
      if (message.role !== 'assistant' || message.durationMs == null || message.durationMs <= 0) continue;
      count += 1;
      totalMs += message.durationMs;
      tokens +=
        message.completionTokens != null && message.completionTokens > 0
          ? message.completionTokens
          : estimateTokens(message.content);
    }
    if (count === 0 || totalMs <= 0) {
      return { replyAvgMs: null, replyTotalMs: null, replyTps: null };
    }
    return {
      replyAvgMs: totalMs / count,
      replyTotalMs: totalMs,
      replyTps: tokens / (totalMs / 1000),
    };
  }

  function formatReplyDuration(ms: number | null): string {
    if (ms == null) return '—';
    return formatPhaseWait(ms);
  }

  function formatReplyTps(tps: number | null): string {
    if (tps == null || !Number.isFinite(tps)) return '—';
    const rounded = tps < 10 ? Math.round(tps * 10) / 10 : Math.round(tps);
    return $t('chat.tokens.perSecond', { n: String(rounded).replace(/\.0$/, '') });
  }

  function updateStatsMaxHeight() {
    const btn = statsEl?.querySelector('.context-ring');
    const chat = statsEl?.closest('.chat');
    if (!(btn instanceof HTMLElement) || !(chat instanceof HTMLElement)) {
      statsMaxHeight = 'min(70vh, 420px)';
      return;
    }
    const gap = 8;
    const available = chat.getBoundingClientRect().bottom - btn.getBoundingClientRect().bottom - gap;
    const capped = Math.max(160, Math.min(480, available));
    statsMaxHeight = `${capped}px`;
  }

  function toggleStats(e?: MouseEvent) {
    e?.stopPropagation();
    if (statsOpen) {
      closeStats();
      return;
    }
    statsDetailsOpen = false;
    statsSnapshot = computeTokenStatsSnapshot();
    updateStatsMaxHeight();
    statsOpen = true;
  }

  function closeStats() {
    statsOpen = false;
    statsDetailsOpen = false;
  }

  function toggleStatsDetails(e?: MouseEvent) {
    e?.stopPropagation();
    statsDetailsOpen = !statsDetailsOpen;
  }

  function toggleArchive(e?: MouseEvent) {
    e?.stopPropagation();
    archiveOpen = !archiveOpen;
  }

  function closeArchive() {
    archiveOpen = false;
  }

  function openFromArchive(entry: ChatArchiveEntry) {
    closeArchive();
    const current = activeSessionId();
    rememberSessionDraft(current, chatInput?.getPayload().text ?? '');
    snapshotScroll();
    openArchivedChatSession(entry);
    chatInput?.setDraft('');
    chatInput?.focus();
  }

  $effect(() => {
    if (!statsOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const t = ev.target;
      if (t instanceof Node && statsEl?.contains(t)) return;
      closeStats();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeStats();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  });

  $effect(() => {
    if (!archiveOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const t = ev.target;
      if (t instanceof Node && archiveEl?.contains(t)) return;
      closeArchive();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeArchive();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  });

  function toggleClearConfirm(e?: MouseEvent) {
    e?.stopPropagation();
    clearConfirmOpen = !clearConfirmOpen;
  }

  function closeClearConfirm() {
    clearConfirmOpen = false;
  }

  function confirmClearChat() {
    clearChat();
    clearConfirmOpen = false;
  }

  $effect(() => {
    if (!closeConfirmOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const t = ev.target;
      if (t instanceof Node && (closeSessionEl?.contains(t) || closePopoverEl?.contains(t))) return;
      closeCloseConfirm();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeCloseConfirm();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  });

  $effect(() => {
    if (!clearConfirmOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const t = ev.target;
      if (t instanceof Node && (clearWideEl?.contains(t) || clearCompactEl?.contains(t))) return;
      closeClearConfirm();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeClearConfirm();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  });

  const planExecuting = $derived($planState?.status === 'executing');
  const busy = $derived(running);
  const STOP_UNLOCK_DELAY_MS = 300;
  let stopUnlockPendingBySession = $state<Record<string, true>>({});
  const stopUnlockTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const stopCooldown = $derived(!!stopUnlockPendingBySession[$activeChatSessionId]);

  $effect(() => {
    return () => {
      for (const timer of stopUnlockTimers.values()) clearTimeout(timer);
      stopUnlockTimers.clear();
    };
  });
  /** Ask mode and conflict-resolve sessions show clickable <answer> options. */
  const conflictResolveSession = $derived(
    $chatSessions.find((s) => s.id === $activeChatSessionId)?.conflictResolve === true,
  );
  const httpClientSession = $derived(
    $chatSessions.find((s) => s.id === $activeChatSessionId)?.httpClient ?? null,
  );
  const dbClientSession = $derived(
    $chatSessions.find((s) => s.id === $activeChatSessionId)?.dbClient ?? null,
  );
  const pinnedSkillIds = $derived(
    $chatSessions.find((s) => s.id === $activeChatSessionId)?.pinnedSkillIds ?? [],
  );
  const skillsAvailable = $derived(!conflictResolveSession && !httpClientSession && !dbClientSession);
  const canPickAnswer = $derived($chatMode === 'ask' || conflictResolveSession);

  /** Last phase label, kept on screen while tools run and the store is already cleared. */
  let heldPhase = $state<StreamPhase | null>(null);

  $effect(() => {
    const phase = $agentStreamPhase;
    if (phase) heldPhase = phase;
    else if (!busy) heldPhase = null;
  });

  const shownPhase = $derived(
    !busy
      ? null
      : activeRun.status === 'queued'
        ? { phase: 'thinking' as const, message: $t('chat.phase.queued') }
        : ($agentStreamPhase ?? heldPhase),
  );
  const phaseWaitActive = $derived(!!shownPhase);

  $effect(() => {
    if (!phaseWaitActive) {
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

  function togglePinnedSkill(id: string) {
    const current = pinnedSkillIds;
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    writeSessionPinnedSkills($activeChatSessionId, next);
  }

  async function deliverPrompt(
    rawText: string,
    mentions: ChatMention[] = [],
    parts: UserMessagePart[] = [],
  ) {
    // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
    // const maskedPrompt = maskData(rawText);
    const hasImages = parts.some(
      (p) => p.type === 'image' || (p.type === 'mention' && !p.kind && isVisionImagePath(p.path)),
    );
    const quality = assessPromptQuality(rawText);
    if (quality.verdict === 'reject' && !hasImages) {
      promptRejectOpen = true;
      return;
    }
    if (quality.verdict === 'ask' && !hasImages && $chatMode !== 'ask' && !httpClientSession && !dbClientSession) {
      chatMode.set('ask');
      onToast($t('chat.toast.shortPromptAsk'));
      modeSwitchPulse = true;
      if (modeSwitchPulseTimer) clearTimeout(modeSwitchPulseTimer);
      modeSwitchPulseTimer = setTimeout(() => {
        modeSwitchPulse = false;
        modeSwitchPulseTimer = null;
      }, 1800);
    }
    pinBottom = true;
    // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
    // const userText = dbClientSession ? rawText : maskedPrompt.text;
    // const maskedParts = dbClientSession
    //   ? parts
    //   : parts.map((p) => (p.type === 'text' ? { ...p, text: maskData(p.text).text } : p));
    const userText = rawText;
    const maskedParts = parts;
    const sessionId = activeSessionId();
    try {
      await runAgent(
        userText,
        {
          confirmDangerous: onConfirm,
          openFile: onOpenFile,
          onError: onToast,
        },
        mentions,
        maskedParts,
        sessionId,
      );
    } catch {
      /* runAgent reports through onError */
    }
  }

  async function send() {
    if (busy || stopCooldown || !chatInput) return;
    const { text, mentions, parts } = chatInput.getPayload();
    const hasImages = parts.some((p) => p.type === 'image');
    if (!text.trim() && !mentions.length && !hasImages) return;
    const rawText = text.trim() || mentions.map((m) => m.path).join(' ');
    chatInput.clear();
    await deliverPrompt(rawText, mentions, parts);
  }

  function pickAnswer(option: string) {
    if (busy || stopCooldown) return;
    const text = option.trim();
    if (!text) return;
    void deliverPrompt(text);
  }

  async function retryError(errorId: string) {
    if (busy || stopCooldown) return;
    await retryAfterError(
      errorId,
      {
        confirmDangerous: onConfirm,
        openFile: onOpenFile,
        onError: onToast,
      },
      activeSessionId(),
    );
  }

  let personalDataBusy = $state(false);

  async function readPersonalDataSource(path: string): Promise<string | null> {
    const open = get(openFiles).find((file) => file.path === path);
    if (open) return open.content;
    const fs = getWorkspace();
    if (!fs) return null;
    try {
      return await fs.readFile(path);
    } catch {
      return null;
    }
  }

  async function showPersonalDataFiles(errorId: string) {
    if (personalDataBusy) return;
    personalDataBusy = true;
    try {
      const paths = personalDataCandidatePaths(get(messages), errorId);
      const lines = new Map<string, number | null>();
      let matched = 0;
      for (const path of paths) {
        const text = await readPersonalDataSource(path);
        const line = text == null ? null : firstProxyPersonalDataLine(text);
        lines.set(path, line);
        if (line != null) matched += 1;
        if (matched > PERSONAL_DATA_FILE_CAP) break;
      }
      const { hits, truncated } = takePersonalDataHits(paths, (path) => lines.get(path) ?? null);
      if (!hits.length) {
        onToast($t('chat.toast.noPersonalData'));
        return;
      }
      if (truncated) onToast($t('chat.toast.firstFiles'));
      for (const hit of hits) {
        await openFileTab(hit.path);
        revealEditorLine(hit.path, hit.line);
        await tick();
      }
      const first = hits[0];
      if (first && hits.length > 1) {
        await openFileTab(first.path);
        revealEditorLine(first.path, first.line);
        await tick();
      }
    } catch (e) {
      reportToastError(onToast, e);
    } finally {
      personalDataBusy = false;
    }
  }

  function pad2(n: number) {
    return n < 10 ? `0${n}` : String(n);
  }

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

  function stop() {
    const id = activeSessionId();
    stopAgent();
    if (!id) return;
    const prev = stopUnlockTimers.get(id);
    if (prev) clearTimeout(prev);
    stopUnlockPendingBySession = { ...stopUnlockPendingBySession, [id]: true };
    const timer = setTimeout(() => {
      stopUnlockTimers.delete(id);
      if (!stopUnlockPendingBySession[id]) return;
      const next = { ...stopUnlockPendingBySession };
      delete next[id];
      stopUnlockPendingBySession = next;
    }, STOP_UNLOCK_DELAY_MS);
    stopUnlockTimers.set(id, timer);
  }

  function addSession() {
    const current = activeSessionId();
    rememberSessionDraft(current, chatInput?.getPayload().text ?? '');
    snapshotScroll();
    const next = createChatSession();
    switchChatSession(next);
    chatInput?.setDraft('');
    chatInput?.focus();
  }

  /** Automation `openChat(prompt, title)` — new tab with draft text (or immediate send). */
  $effect(() => {
    const req = $openChatRequest;
    if (!req) return;
    openChatRequest.set(null);
    const current = activeSessionId();
    rememberSessionDraft(current, chatInput?.getPayload().text ?? '');
    snapshotScroll();
    const next = createChatSession();
    if (req.title) writeSessionTitle(next, req.title);
    if (req.conflictResolve) {
      writeSessionConflictResolve(next, true);
      writeSessionMode(next, 'agent');
      writeSessionRequest(next, selectModelRequestPreset(readSessionRequest(next), 'low'));
    }
    if (req.httpClient) {
      writeSessionHttpClient(next, req.httpClient);
      writeSessionMode(next, 'agent');
    }
    if (req.dbClient) {
      writeSessionDbClient(next, req.dbClient);
      writeSessionMode(next, 'agent');
    }
    switchChatSession(next);
    ui.update((u) => (u.rightVisible ? u : { ...u, rightVisible: true }));
    const mentions = req.mentions ?? [];
    if (req.send && req.prompt.trim()) {
      chatInput?.setDraft('');
      const parts: UserMessagePart[] = [
        { type: 'text', text: req.prompt },
        ...mentions.map((mention) => ({ type: 'mention' as const, ...mention })),
      ];
      void deliverPrompt(req.prompt, mentions, parts);
      return;
    }
    const draft =
      mentions.length && req.prompt && !/\s$/.test(req.prompt) ? `${req.prompt} ` : req.prompt;
    rememberSessionDraft(next, req.prompt);
    chatInput?.setDraft(draft);
    window.getSelection()?.removeAllRanges();
    for (const mention of mentions) chatInput?.insertMention(mention);
    chatInput?.focus();
  });

  function selectSession(id: string) {
    const current = activeSessionId();
    if (!id || id === current) return;
    rememberSessionDraft(current, chatInput?.getPayload().text ?? '');
    snapshotScroll();
    switchChatSession(id);
    chatInput?.setDraft(sessionDraft(id));
    chatInput?.focus();
  }

  function closeCloseConfirm() {
    closeConfirmOpen = false;
    closeTargetId = null;
  }

  function placeClosePopover(anchor: HTMLElement | null) {
    if (!(anchor && sessionBarEl)) return;
    const bar = sessionBarEl.getBoundingClientRect();
    const rect = anchor.getBoundingClientRect();
    closePopoverTop = rect.bottom - bar.top + 6;
    closePopoverLeft = Math.max(8, Math.min(rect.left - bar.left, bar.width - 188));
  }

  function openCloseConfirm(id: string, mode: 'one' | 'others', anchor: HTMLElement | null) {
    closeMode = mode;
    closeTargetId = id;
    closeSessionEl = anchor;
    placeClosePopover(anchor);
    closeConfirmOpen = true;
  }

  function askCloseSessionById(e: MouseEvent, id: string) {
    e.stopPropagation();
    e.preventDefault();
    if (!id || $chatSessions.length < 2) return;
    if (closeConfirmOpen && closeTargetId === id && closeMode === 'one') {
      closeCloseConfirm();
      return;
    }
    const btn = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    openCloseConfirm(id, 'one', btn);
  }

  function askCloseSession(e: MouseEvent) {
    askCloseSessionById(e, activeSessionId());
  }

  function confirmCloseSession() {
    const id = closeTargetId;
    const mode = closeMode;
    closeCloseConfirm();
    if (!id || $chatSessions.length < 2) return;
    if (mode === 'others') {
      const active = activeSessionId();
      for (const session of $chatSessions) {
        if (session.id === id) continue;
        if (sessionRunOf(session.id).status !== 'idle') stopSession(session.id);
      }
      closeOtherChatSessions(id);
      if (active !== id) chatInput?.setDraft(sessionDraft(activeSessionId()));
      return;
    }
    const wasActive = id === activeSessionId();
    if (sessionRunOf(id).status !== 'idle') stopSession(id);
    closeChatSession(id);
    if (wasActive) chatInput?.setDraft(sessionDraft(activeSessionId()));
  }

  function closeSessionMenu() {
    sessionMenuOpen = false;
  }

  function openSessionMenu(e: MouseEvent, id: string) {
    e.preventDefault();
    e.stopPropagation();
    sessionMenuId = id;
    sessionMenuX = e.clientX;
    sessionMenuY = e.clientY;
    sessionMenuEl = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    sessionMenuOpen = true;
  }

  async function startRenameSession() {
    const id = sessionMenuId;
    const session = id ? $chatSessions.find((item) => item.id === id) : undefined;
    if (!session) return;
    renameValue = sessionTitle(session);
    renamingId = session.id;
    closeSessionMenu();
    await tick();
    renameInputEl?.focus();
    renameInputEl?.select();
  }

  function cancelRenameSession() {
    renamingId = null;
  }

  function commitRenameSession() {
    const id = renamingId;
    if (!id) return;
    const next = renameValue;
    renamingId = null;
    writeSessionTitle(id, next);
  }

  function askCloseFromMenu(mode: 'one' | 'others') {
    const id = sessionMenuId;
    const anchor = sessionMenuEl;
    closeSessionMenu();
    if (!id || $chatSessions.length < 2) return;
    openCloseConfirm(id, mode, anchor);
  }

  const sessionMenuItems = $derived.by((): MenuItem[] => {
    const alone = $chatSessions.length < 2;
    return [
      { id: 'rename', label: $t('chat.session.rename'), onclick: startRenameSession },
      { id: 'close', label: $t('chat.session.close'), disabled: alone, onclick: () => askCloseFromMenu('one') },
      {
        id: 'close-others',
        label: $t('chat.session.closeOthers'),
        disabled: alone,
        onclick: () => askCloseFromMenu('others'),
      },
    ];
  });

  function sessionStatusMark(id: string): 'running' | 'queued' | '' {
    const status = $sessionRuns[id]?.status;
    if (status === 'running') return 'running';
    if (status === 'queued') return 'queued';
    return '';
  }

  async function setMode(next: ChatMode) {
    if (httpClientSession || dbClientSession) return;
    if (next === $chatMode) {
      if (next === 'plan' && $planState) focusExistingPlanTab();
      return;
    }

    if (planExecuting) {
      const ok = await onConfirm($t('chat.plan.modeSwitchConfirm'));
      if (!ok) return;
      stopAgent();
      setPlanStatus('ready');
    }

    chatMode.set(next);
    if (next === 'plan' && $planState) {
      focusExistingPlanTab();
    }
    if (next === 'browser') {
      const id = get(activeChatSessionId);
      if (id) openBrowserTab(id);
      if (isDesktop() && id) {
        void import('@tauri-apps/api/core').then(({ invoke }) => {
          void invoke('browser_ensure_session', { session: id }).catch(() => {});
        });
      }
    }
  }

  const MODE_OPTIONS: { id: ChatMode; label: string }[] = $derived([
    ...(isDesktop() ? [{ id: 'general' as const, label: $t('chat.mode.agent') }] : []),
    { id: 'agent', label: isDesktop() ? $t('chat.mode.agentCode') : $t('chat.mode.agent') },
    ...(isDesktop()
      ? [
          { id: 'terminal' as const, label: $t('chat.mode.agentTerminal') },
          { id: 'browser' as const, label: $t('chat.mode.agentBrowser') },
        ]
      : []),
    { id: 'plan', label: $t('chat.mode.plan') },
    { id: 'ask', label: $t('chat.mode.ask') },
  ]);

  function selectMode(id: string) {
    if (
      id === 'agent' ||
      id === 'plan' ||
      id === 'ask' ||
      ((id === 'general' || id === 'terminal' || id === 'browser') && isDesktop())
    ) {
      void setMode(id);
    }
  }

  const pendingTerminalApprovals = $derived(
    $terminalApprovals.filter((a) => a.chatSessionId === $activeChatSessionId),
  );

  const presetMark = $derived(
    MODEL_REQUEST_PRESET_OPTIONS.find((opt) => opt.id === $modelRequest.preset) ??
      MODEL_REQUEST_PRESET_OPTIONS[1],
  );

  const {
    elements: {
      trigger: actionsTrigger,
      menu: actionsMenu,
      item: actionsItem,
    },
    states: { open: actionsOpen },
  } = createDropdownMenu({
    forceVisible: true,
    positioning: { placement: 'bottom-end' },
  });

  function clearChat() {
    const id = activeSessionId();
    if (sessionRunOf(id).status !== 'idle') stopSession(id);
    clearMessages();
    resetSessionTokenUsage(id);
    chatInput?.clear();
    attachedForEstimate = [];
    openForEstimate = [];
    projectRulesForEstimate = [];
    expandedContextId = null;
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
    groupMessagesForDisplay($messages, streamIsFinal),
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
    const client = dbClientSession;
    if (!client || !sql.trim()) return;
    void openSessionDbQuery({
      connectionId: client.connectionId,
      database: client.database,
      sql,
    }).catch((error: unknown) => console.warn('open sql', error));
  }

  async function openReviewedCommand(command: string) {
    const text = command.trim();
    if (!isDesktop() || !text) return;
    const fs = getWorkspace();
    const cwd = workspaceRootOf(
      fs && 'rootPath' in fs && typeof fs.rootPath === 'string' ? { rootPath: fs.rootPath } : null,
    );
    if (!cwd) return;
    ui.update((u) => ({ ...u, terminalVisible: true }));
    try {
      const id = await openTerminal({ kind: 'user', cwd, title: $t('chat.terminal.commandTitle') });
      await new Promise((resolve) => setTimeout(resolve, 30));
      writeTerminal(id, text);
    } catch (error) {
      console.warn('open command', error);
    }
  }

  function openReviewedFile(turnId: string, path: string) {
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
    const msgs = $messages;
    const idx = msgs.findIndex((x) => x.id === m.id);
    if (idx < 0) return [m];
    const out = [m];
    for (let i = idx + 1; i < msgs.length; i++) {
      if (msgs[i].role !== 'tool') break;
      out.push(msgs[i]);
    }
    return out;
  }

  const liveTurnMessages = $derived.by(() => {
    if (!busy) return [] as ChatMsg[];
    const msgs = $messages;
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
        planReply: $chatMode === 'plan' ? true : undefined,
        createdAt: 0,
      });
    }
    return buildAnswerDisplayItems(turn, (m) => visibleSegments(m.content, !!m.planReply));
  });

  const liveGroups = $derived(buildActivityGroups(liveActivityItems));

  const activityLine = $derived.by(() => {
    if (!busy) return null;
    if ($chatMode === 'plan') return activeRun.toolLine;
    if (activeRun.toolLine) return activeRun.toolLine;
    if (streaming) {
      return latestActivityStatus(actionsOf(visibleSegments(streaming, false)));
    }
    return latestActivityStatus(
      liveActivityItems.flatMap((item) =>
        item.kind === 'action' ? [{ name: item.seg.name, path: item.seg.path }] : [],
      ),
    );
  });

  $effect(() => {
    const id = $activeChatSessionId;
    void $messages;
    void streaming;
    void busy;
    void shownPhase?.phase;
    void shownPhase?.message;
    void liveGroups.length;
    void activityLine;
    const switched = id !== seenSession;
    seenSession = id;
    if (switched) restoringScroll = true;
    if (!switched && !pinBottom) return;
    const gen = ++scrollApplyGen;
    applyingScroll = true;
    void tick().then(() => {
      if (!listEl || id !== seenSession || gen !== scrollApplyGen) {
        if (switched && gen === scrollApplyGen) restoringScroll = false;
        if (gen === scrollApplyGen) applyingScroll = false;
        return;
      }
      if (switched) {
        const saved = scrollBySession.get(id);
        listEl.scrollTop = saved != null ? saved : listEl.scrollHeight;
        pinBottom = distanceFromBottom(listEl) <= BOTTOM_SLACK;
        restoringScroll = false;
        requestAnimationFrame(() => {
          if (gen === scrollApplyGen) applyingScroll = false;
        });
        return;
      }
      followBottom(gen);
    });
  });

  $effect(() => {
    const inner = listInnerEl;
    if (!inner) return;
    const observer = new ResizeObserver(() => {
      if (!pinBottom || restoringScroll || !listEl) return;
      const gen = ++scrollApplyGen;
      applyingScroll = true;
      requestAnimationFrame(() => followBottom(gen));
    });
    observer.observe(inner);
    return () => observer.disconnect();
  });

  /** Last answer group absorbs streaming content when stream is final. */
  const streamMergedIntoAnswer = $derived.by(() => {
    if (!streamIsFinal || !displayGroups.length) return false;
    const last = displayGroups[displayGroups.length - 1];
    return last.type === 'answer';
  });

  const historyFindLight = $derived(isLightIdeTheme(normalizeIdeTheme($ui.ideTheme)));
  const historyFindCounter = $derived.by(() => {
    if (historyFindCount === 0) return '0/0';
    const shown = Math.min(historyFindIndex, historyFindCount - 1) + 1;
    return `${shown}/${historyFindCount}`;
  });

  function selectionInHistory(): string {
    const host = listEl;
    if (!host) return '';
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.anchorNode || !host.contains(sel.anchorNode)) return '';
    const text = sel.toString();
    if (!text || text.length > 100 || text.includes('\n')) return '';
    return text;
  }

  function closeHistoryFind() {
    historyFindOpen = false;
  }

  function moveHistoryMatch(delta: number) {
    if (historyFindCount <= 0) return;
    historyFindIndex = (historyFindIndex + delta + historyFindCount) % historyFindCount;
  }

  function onHistoryFindInput(event: Event) {
    historyFindQuery = (event.currentTarget as HTMLInputElement).value;
    historyFindIndex = 0;
  }

  function onHistoryFindKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      moveHistoryMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeHistoryFind();
    }
  }

  async function toggleHistoryFind() {
    if (historyFindOpen) {
      closeHistoryFind();
      return;
    }
    historyFindOpen = true;
    await tick();
    historyFindInputEl?.focus();
    historyFindInputEl?.select();
  }

  function historyFindTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false;
    if (historyFindInputEl && (target === historyFindInputEl || historyFindInputEl.contains(target))) {
      return true;
    }
    return !!listEl?.contains(target);
  }

  async function openHistoryFind() {
    const inField = !!historyFindInputEl && document.activeElement === historyFindInputEl;
    if (historyFindOpen && inField) {
      historyFindInputEl?.select();
      return;
    }
    const seed = selectionInHistory();
    if (seed) {
      historyFindQuery = seed;
      historyFindIndex = 0;
    }
    historyFindOpen = true;
    await tick();
    historyFindInputEl?.focus();
    historyFindInputEl?.select();
  }

  $effect(() => {
    const root = listEl;
    const q = historyFindQuery;
    const open = historyFindOpen;
    const index = historyFindIndex;
    void $messages;
    void streaming;
    if (!root) return;
    let cancelled = false;
    void tick().then(() => {
      if (cancelled || !listEl) return;
      clearFindMarks(listEl, 'chat-find');
      if (!open || !q) {
        if (historyFindCount !== 0) historyFindCount = 0;
        return;
      }
      const { text, spans } = collectFindText(listEl, (parent) => !!parent.closest('.cm-editor'));
      const ranges = findTextRanges(text, q);
      const active = ranges.length === 0 ? 0 : index >= ranges.length ? 0 : index;
      applyFindMarks(spans, ranges, active, 'chat-find', 'chat-find-current');
      revealFindMark(listEl, 'chat-find-current');
      if (historyFindCount !== ranges.length) historyFindCount = ranges.length;
      if (active !== index) historyFindIndex = active;
    });
    return () => {
      cancelled = true;
    };
  });

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && historyFindOpen && historyFindTarget(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        closeHistoryFind();
        return;
      }
      const mod = (event.metaKey || event.ctrlKey) && !(event.metaKey && event.ctrlKey);
      if (!mod || event.altKey || event.shiftKey || event.code !== 'KeyF' || event.repeat) return;
      if (!historyFindTarget(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void openHistoryFind();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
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

  async function copyHistory() {
    if (!$messages.length) {
      onToast($t('chat.toast.noMessages'));
      return;
    }
    const text = JSON.stringify($messages, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      onToast($t('chat.toast.historyCopied'));
    } catch (e) {
      reportToastError(onToast, e);
    }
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
</script>

<div class="chat" aria-busy={busy}>
  <header class:archive-open={archiveOpen}>
    <div class="session-tabs" role="tablist" aria-label={$t('chat.session.tabs')}>
      {#each $chatSessions as session (session.id)}
        {@const mark = sessionStatusMark(session.id)}
        {@const label = sessionTitle(session)}
        <div
          class="session-tab"
          class:active={session.id === $activeChatSessionId}
          class:named={label !== $t('chat.session.defaultTitle', { n: session.n })}
          class:renaming={renamingId === session.id}
          role="tab"
          aria-selected={session.id === $activeChatSessionId}
          aria-label={label}
          tabindex="0"
          title={renamingId === session.id ? undefined : label}
          onclick={() => selectSession(session.id)}
          oncontextmenu={(e) => openSessionMenu(e, session.id)}
          onkeydown={(e) => {
            if (renamingId === session.id) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              selectSession(session.id);
            }
          }}
        >
          {#if renamingId === session.id}
            <input
              class="session-tab-rename"
              bind:this={renameInputEl}
              bind:value={renameValue}
              aria-label={$t('chat.session.tabName')}
              onclick={(e) => e.stopPropagation()}
              onkeydown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitRenameSession();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelRenameSession();
                }
              }}
              onblur={commitRenameSession}
            />
          {:else}
            <span class="session-tab-label">{label}</span>
          {/if}
          {#if mark === 'running'}
            <span class="session-tab-pulse" aria-label={$t('chat.session.running')} title={$t('chat.session.running')}></span>
          {:else if mark === 'queued'}
            <span class="session-tab-mark">{$t('chat.session.queued')}</span>
          {/if}
          {#if $chatSessions.length >= 2}
            <button
              type="button"
              class="session-tab-close"
              title={$t('chat.session.closeTitle')}
              aria-label={$t('chat.session.closeNamed', { title: sessionTitle(session) })}
              aria-expanded={closeConfirmOpen && closeTargetId === session.id && closeMode === 'one'}
              aria-controls="close-session-tip"
              onclick={(e) => askCloseSessionById(e, session.id)}
            >
              <X size={12} />
            </button>
          {/if}
        </div>
      {/each}
    </div>
    <div class="meta">
      <button
        type="button"
        class="icon"
        title={$t('chat.session.new')}
        aria-label={$t('chat.session.new')}
        onclick={addSession}
      >
        <Plus size={16} />
      </button>
      <div class="archive-wrap" bind:this={archiveEl}>
        <button
          class="icon"
          class:active={archiveOpen}
          type="button"
          title={$t('chat.session.history')}
          aria-label={$t('chat.session.history')}
          aria-expanded={archiveOpen}
          aria-controls="chat-archive-popover"
          onclick={(e) => toggleArchive(e)}
        >
          <Clock size={16} />
        </button>
        {#if archiveOpen}
          <div id="chat-archive-popover" class="chat-archive-popover" role="dialog" aria-label={$t('chat.session.history')}>
            {#if $chatHistoryLimit <= 0}
              <p class="chat-archive-empty">{$t('chat.session.historyOff')}</p>
            {:else if $chatArchive.length === 0}
              <p class="chat-archive-empty">{$t('chat.session.historyEmpty')}</p>
            {:else}
              <ul>
                {#each $chatArchive as entry (entry.id)}
                  <li>
                    <button type="button" class="chat-archive-item" onclick={() => openFromArchive(entry)}>
                      <span class="chat-archive-title">{sessionTitle(entry)}</span>
                      {#if entry.createdAt > 0}
                        <span class="chat-archive-date">{formatMsgTimeTitle(entry.createdAt)}</span>
                      {/if}
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {/if}
      </div>
      {#if onTogglePanel}
        <button
          class="icon panel-hide"
          type="button"
          title={$t('chat.session.hide')}
          aria-label={$t('chat.session.hide')}
          onclick={onTogglePanel}
        >
          <PanelRightClose size={16} />
        </button>
      {/if}
    </div>
  </header>

  <div class="session-bar" bind:this={sessionBarEl}>
    <div class="session-tools">
      <span class="context-stats" bind:this={statsEl}>
        <button
          type="button"
          class="context-ring"
          class:active={statsOpen}
          class:warn={contextRatio >= 0.7 && contextRatio < 0.9}
          class:danger={contextRatio >= 0.9 && contextRatio < 1}
          class:over={contextRatio >= 1}
          title={contextLabel}
          aria-label={$t('chat.stats.contextComposition', { label: contextLabel })}
          aria-expanded={statsOpen}
          aria-controls="context-stats-tip"
          onclick={(e) => toggleStats(e)}
        >
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <circle class="context-ring-track" cx="10" cy="10" r={contextRingRadius} />
            <circle
              class="context-ring-fill"
              cx="10"
              cy="10"
              r={contextRingRadius}
              stroke-dasharray="{contextFill * contextRingLength} {contextRingLength}"
              transform="rotate(-90 10 10)"
            />
          </svg>
        </button>
        {#if statsOpen && statsSnapshot}
          <span
            id="context-stats-tip"
            class="context-stats-popover"
            role="dialog"
            style:max-height={statsMaxHeight}
          >
            {#if statsSnapshot.spent}
              <div class="context-stats-row">
                <span>{statsSnapshot.spent.hasBilling ? $t('chat.stats.billed') : $t('chat.stats.spent')}</span>
                <span class="context-stats-value" title={exactTokenTitle(spentTotal(statsSnapshot.spent))}>
                  {formatTokenCount(spentTotal(statsSnapshot.spent))}
                </span>
              </div>
              <div class="context-stats-row">
                <span>{$t('chat.stats.inOut')}</span>
                <span
                  class="context-stats-value"
                  title="{exactTokenTitle(statsSnapshot.spent.promptTokens)} / {exactTokenTitle(statsSnapshot.spent.completionTokens)}"
                >
                  {formatTokenCount(statsSnapshot.spent.promptTokens)} / {formatTokenCount(statsSnapshot.spent.completionTokens)}
                </span>
              </div>
            {:else}
              <div class="context-stats-row">
                <span>{$t('chat.stats.messagesEstimate')}</span>
                <span class="context-stats-value">
                  ~{formatTokenCount(statsSnapshot.history.outgoing)} / ~{formatTokenCount(statsSnapshot.history.incoming)}
                </span>
              </div>
            {/if}
            <div class="context-stats-row">
              <span>{$t('chat.stats.avgSpeed')}</span>
              <span class="context-stats-value">{formatReplyTps(statsSnapshot.replyTps)}</span>
            </div>
            <div class="context-stats-row">
              <span>{$t('chat.stats.avgReplyTime')}</span>
              <span class="context-stats-value">{formatReplyDuration(statsSnapshot.replyAvgMs)}</span>
            </div>
            <button
              class="context-stats-details-toggle"
              type="button"
              aria-expanded={statsDetailsOpen}
              onclick={toggleStatsDetails}
            >
              <span>{statsDetailsOpen ? $t('chat.stats.hide') : $t('chat.stats.more')}</span>
              {#if statsDetailsOpen}
                <ChevronUp size={14} />
              {:else}
                <ChevronDown size={14} />
              {/if}
            </button>
            {#if statsDetailsOpen}
            {#if statsSnapshot.spent}
              <div class="history-token-stats">
                <div class="context-stats-row total">
                  <span>{$t('chat.stats.spent')}</span>
                  <span class="context-stats-value" title={exactTokenTitle(spentTotal(statsSnapshot.spent))}>
                    {formatTokenCount(spentTotal(statsSnapshot.spent))}
                  </span>
                </div>
                {#if statsSnapshot.spent.hasBilling}
                  <div class="context-stats-row">
                    <span>{$t('chat.stats.billedBalance')}</span>
                    <span class="context-stats-value" title={exactTokenTitle(statsSnapshot.spent.billableTokens)}>
                      {formatTokenCount(statsSnapshot.spent.billableTokens)}
                    </span>
                  </div>
                {/if}
                <div class="context-stats-row">
                  <span>{$t('chat.stats.requests')}</span>
                  <span class="context-stats-value">{statsSnapshot.spent.requests}</span>
                </div>
                <div class="context-stats-row">
                  <span>{$t('chat.stats.prompt')}</span>
                  <span class="context-stats-value" title={exactTokenTitle(statsSnapshot.spent.promptTokens)}>
                    {formatTokenCount(statsSnapshot.spent.promptTokens)}
                  </span>
                </div>
                {#if statsSnapshot.spent.precachedTokens > 0}
                  <div class="context-stats-row">
                    <span>{$t('chat.stats.cache')}</span>
                    <span class="context-stats-value" title={exactTokenTitle(statsSnapshot.spent.precachedTokens)}>
                      {formatTokenCount(statsSnapshot.spent.precachedTokens)} · −{formatTokenCount(cacheSaving(statsSnapshot.spent.precachedTokens))}
                    </span>
                  </div>
                {/if}
                <div class="context-stats-row">
                  <span>{$t('chat.stats.completion')}</span>
                  <span class="context-stats-value" title={exactTokenTitle(statsSnapshot.spent.completionTokens)}>
                    {formatTokenCount(statsSnapshot.spent.completionTokens)}
                  </span>
                </div>
                {#if statsSnapshot.spent.reasoningTokens > 0}
                  <div class="context-stats-row">
                    <span>{$t('chat.stats.reasoning')}</span>
                    <span class="context-stats-value" title={exactTokenTitle(statsSnapshot.spent.reasoningTokens)}>
                      {formatTokenCount(statsSnapshot.spent.reasoningTokens)}
                    </span>
                  </div>
                {/if}
                <div class="context-stats-row">
                  <span>{$t('chat.stats.replyTimeTotal')}</span>
                  <span class="context-stats-value">{formatReplyDuration(statsSnapshot.replyTotalMs)}</span>
                </div>
              </div>
            {/if}
            <div class="history-token-stats">
            <div class="context-stats-row total">
              <span>{$t('chat.stats.currentContext')}</span>
            </div>
            <div class="context-stats-row">
              <span>{$t('chat.stats.contextWindow')}</span>
              <span class="context-stats-value">~{formatTokenCount(statsSnapshot.contextWindow)}</span>
            </div>
            <div class="context-stats-row total">
              <span>{$t('chat.stats.focusTotal')}</span>
              <span class="context-stats-value">~{formatTokenCount(statsSnapshot.total)}</span>
            </div>
            <div class="context-stats-sections">
              {#each statsSnapshot.sections as section (section.id)}
                <div class="context-stats-section">
                  <div class="context-stats-row">
                    <span>{section.title}</span>
                    <span class="context-stats-value">~{formatTokenCount(section.tokens)}</span>
                  </div>
                  {#if section.items?.length}
                    <div class="context-stats-items">
                      {#each section.items as item, i (section.id + ':' + i + ':' + item.label)}
                        <div class="context-stats-row item">
                          <span class="context-stats-item-label" title={item.label}>{item.label}</span>
                          <span class="context-stats-value">~{formatTokenCount(item.tokens)}</span>
                        </div>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
            </div>
            <div class="history-token-stats">
              <div class="context-stats-row total">
                <span>{$t('chat.stats.messageMix')}</span>
                <span class="context-stats-value">~{formatTokenCount(statsSnapshot.history.total)}</span>
              </div>
              {#if !statsSnapshot.spent}
                <div class="context-stats-row">
                  <span>{$t('chat.stats.replyTimeTotal')}</span>
                  <span class="context-stats-value">{formatReplyDuration(statsSnapshot.replyTotalMs)}</span>
                </div>
              {/if}
              <div class="history-token-head">
                <svg class="history-token-ring" viewBox="0 0 40 40" width="72" height="72" aria-hidden="true">
                  <circle class="history-token-track" cx="20" cy="20" r={historyRingRadius} />
                  {#each statsSnapshot.arcs as arc (arc.id)}
                    <circle
                      class="history-token-arc"
                      cx="20"
                      cy="20"
                      r={historyRingRadius}
                      stroke={arc.color}
                      stroke-dasharray="{arc.share * historyRingLength} {historyRingLength}"
                      stroke-dashoffset={-arc.offset * historyRingLength}
                      transform="rotate(-90 20 20)"
                    />
                  {/each}
                </svg>
                <div class="history-token-sums">
                  <div class="context-stats-row">
                    <span>{$t('chat.stats.outgoing')}</span>
                    <span class="context-stats-value">
                      ~{formatTokenCount(statsSnapshot.history.outgoing)}
                      · {historyShareLabel(
                        statsSnapshot.history.total ? statsSnapshot.history.outgoing / statsSnapshot.history.total : 0,
                        statsSnapshot.history.outgoing,
                      )}
                    </span>
                  </div>
                  <div class="context-stats-row">
                    <span>{$t('chat.stats.incoming')}</span>
                    <span class="context-stats-value">
                      ~{formatTokenCount(statsSnapshot.history.incoming)}
                      · {historyShareLabel(
                        statsSnapshot.history.total ? statsSnapshot.history.incoming / statsSnapshot.history.total : 0,
                        statsSnapshot.history.incoming,
                      )}
                    </span>
                  </div>
                </div>
              </div>
              {#if statsSnapshot.arcs.length}
                <div class="history-token-slices">
                  {#each statsSnapshot.arcs as arc (arc.id)}
                    <div class="context-stats-row item">
                      <span class="history-token-label" title={arc.label}>
                        <span class="history-token-swatch" style:background={arc.color}></span>
                        {arc.label}
                      </span>
                      <span class="context-stats-value">
                        {historyShareLabel(arc.share, arc.tokens)}
                        · ~{formatTokenCount(arc.tokens)}
                      </span>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
            {#if statsSnapshot.switches.total > 0}
              <div class="history-token-stats">
                <div class="context-stats-row total">
                  <span>{$t('chat.stats.modeSwitches')}</span>
                  <span class="context-stats-value">{statsSnapshot.switches.total}</span>
                </div>
                {#each modeSwitchParts(statsSnapshot.switches) as part (part.label)}
                  <div class="context-stats-row item">
                    <span>{part.label}</span>
                    <span class="context-stats-value">{part.count}</span>
                  </div>
                {/each}
              </div>
            {/if}
            {/if}
          </span>
        {/if}
      </span>
      {#if showTokenBalance}
        <span class="token-balance" title={$t('chat.stats.balanceTitle')}>
          {tokenBalanceLabel}
        </span>
      {/if}
      <div class="actions-wide">
        <button
          class="icon"
          class:active={historyFindOpen}
          type="button"
          title={historyFindOpen ? $t('chat.find.hide') : $t('chat.find.show')}
          aria-label={historyFindOpen ? $t('chat.find.hide') : $t('chat.find.show')}
          aria-pressed={historyFindOpen}
          onclick={() => void toggleHistoryFind()}
        >
          <Search size={14} />
        </button>
        <button
          class="icon"
          type="button"
          title={$t('chat.history.copy')}
          onclick={() => void copyHistory()}
        >
          <Copy size={14} />
        </button>
        <span class="clear-wrap" bind:this={clearWideEl}>
          <button
            class="icon"
            class:active={clearConfirmOpen}
            type="button"
            title={$t('chat.history.clear')}
            aria-label={$t('chat.history.clear')}
            aria-expanded={clearConfirmOpen}
            aria-controls="clear-confirm-tip"
            onclick={(e) => toggleClearConfirm(e)}
          >
            <Trash2 size={14} />
          </button>
          {#if clearConfirmOpen}
            <span id="clear-confirm-tip" class="clear-confirm-popover" role="dialog" aria-label={$t('chat.history.clearConfirmLabel')}>
              <p class="clear-confirm-text">{$t('chat.history.clearQuestion')}</p>
              <div class="clear-confirm-actions">
                <button class="btn btn-ghost btn-sm" type="button" onclick={closeClearConfirm}>{$t('chat.action.cancel')}</button>
                <button class="btn btn-sm" type="button" onclick={confirmClearChat}>{$t('chat.history.clearDo')}</button>
              </div>
            </span>
          {/if}
        </span>
      </div>
      <span class="actions-compact clear-wrap" bind:this={clearCompactEl}>
        <button
          class="icon"
          class:active={$actionsOpen || clearConfirmOpen}
          type="button"
          title={$t('chat.actions.menu')}
          aria-label={$t('chat.actions.menu')}
          use:melt={$actionsTrigger}
        >
          <MoreHorizontal size={14} />
        </button>
        {#if $actionsOpen}
          <div class="actions-menu" use:melt={$actionsMenu}>
            <div
              class="actions-menu-item"
              use:melt={$actionsItem}
              onclick={() => void toggleHistoryFind()}
            >
              <Search size={14} aria-hidden="true" />
              <span>{historyFindOpen ? $t('chat.find.hide') : $t('chat.find.show')}</span>
            </div>
            <div
              class="actions-menu-item"
              use:melt={$actionsItem}
              onclick={() => void copyHistory()}
            >
              <Copy size={14} aria-hidden="true" />
              <span>{$t('chat.history.copy')}</span>
            </div>
            <div
              class="actions-menu-item"
              use:melt={$actionsItem}
              onclick={(e) => toggleClearConfirm(e)}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>{$t('chat.history.clear')}</span>
            </div>
          </div>
        {/if}
        {#if clearConfirmOpen}
          <span class="clear-confirm-popover" role="dialog" aria-label={$t('chat.history.clearConfirmLabel')}>
            <p class="clear-confirm-text">{$t('chat.history.clearQuestion')}</p>
            <div class="clear-confirm-actions">
              <button class="btn btn-ghost btn-sm" type="button" onclick={closeClearConfirm}>{$t('chat.action.cancel')}</button>
              <button class="btn btn-sm" type="button" onclick={confirmClearChat}>{$t('chat.history.clearDo')}</button>
            </div>
          </span>
        {/if}
      </span>
      {#if $chatSessions.length >= 2}
        {@const active = $chatSessions.find((session) => session.id === $activeChatSessionId)}
        <button
          class="icon session-close"
          class:active={closeConfirmOpen}
          type="button"
          title={$t('chat.session.closeTitle')}
          aria-label={$t('chat.session.closeNamed', { title: active ? sessionTitle(active) : '' })}
          aria-expanded={closeConfirmOpen}
          aria-controls="close-session-tip"
          onclick={(e) => askCloseSession(e)}
        >
          <X size={14} />
        </button>
      {/if}
    </div>
    {#if closeConfirmOpen}
      <span
        id="close-session-tip"
        class="clear-confirm-popover session-close-popover"
        role="dialog"
        aria-label={closeMode === 'others'
          ? $t('chat.session.closeOthersConfirm')
          : $t('chat.session.closeConfirm')}
        style:top="{closePopoverTop}px"
        style:left="{closePopoverLeft}px"
        bind:this={closePopoverEl}
      >
        <p class="clear-confirm-text">
          {closeMode === 'others' ? $t('chat.session.closeOthersQuestion') : $t('chat.session.closeQuestion')}
        </p>
        <div class="clear-confirm-actions">
          <button class="btn btn-ghost btn-sm" type="button" onclick={closeCloseConfirm}>{$t('chat.action.cancel')}</button>
          <button class="btn btn-sm" type="button" onclick={confirmCloseSession}>{$t('chat.session.close')}</button>
        </div>
      </span>
    {/if}
  </div>

  {#if historyFindOpen}
    <div class="history-find" role="search">
      <input
        bind:this={historyFindInputEl}
        type="text"
        placeholder={$t('chat.find.show')}
        aria-label={$t('chat.find.show')}
        autocomplete="off"
        spellcheck="false"
        autocorrect="off"
        autocapitalize="off"
        writingsuggestions="false"
        value={historyFindQuery}
        oninput={onHistoryFindInput}
        onkeydown={onHistoryFindKeydown}
      />
      <span class="history-find-count" aria-live="polite">{historyFindCounter}</span>
      <button
        class="history-find-btn"
        type="button"
        title={$t('chat.find.back')}
        aria-label={$t('chat.find.back')}
        disabled={historyFindCount === 0}
        onclick={() => moveHistoryMatch(-1)}
      >
        <ChevronUp size={14} />
      </button>
      <button
        class="history-find-btn"
        type="button"
        title={$t('chat.find.next')}
        aria-label={$t('chat.find.next')}
        disabled={historyFindCount === 0}
        onclick={() => moveHistoryMatch(1)}
      >
        <ChevronDown size={14} />
      </button>
      <button
        class="history-find-btn"
        type="button"
        title={$t('chat.session.close')}
        aria-label={$t('chat.session.close')}
        onclick={closeHistoryFind}
      >
        <X size={14} />
      </button>
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="list"
    bind:this={listEl}
    role="region"
    aria-label={$t('chat.history.region')}
    tabindex="0"
    onscroll={onListScroll}
    onwheel={onListWheel}
    style:--chat-find-bg={historyFindLight ? '#fff8c5' : '#bb8009'}
    style:--chat-find-current={historyFindLight ? '#ffdf5d' : '#f2cc60'}
  >
    <div class="list-inner" bind:this={listInnerEl}>
    {#snippet activityGroupList(groups: ActivityGroup[], turnId: string, listKey: string, defaultOpen: boolean, keepExploreErrors = false, thoughts: string[] = [])}
      <div class="activity-groups">
        {#if thoughts.length && !groups.some((group) => group.kind === 'explore')}
          {@const detailsKey = `${listKey}:explore`}
          <details
            class="activity-group"
            open={activityDetailsOpen(detailsKey, defaultOpen)}
            ontoggle={(e) => onActivityDetailsToggle(detailsKey, e, defaultOpen)}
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
            if (!block.seg) return false;
            if (!keepExploreErrors && group.kind === 'explore' && isExploreError(block.result?.content)) {
              return false;
            }
            return true;
          })}
          {#if visibleBlocks.length || groupThoughts.length}
          <details
            class="activity-group"
            open={activityDetailsOpen(detailsKey, defaultOpen)}
            ontoggle={(e) => onActivityDetailsToggle(detailsKey, e, defaultOpen)}
          >
            <summary>{group.label} · {visibleBlocks.length + groupThoughts.length}</summary>
            {#each groupThoughts as body, i (`${listKey}:thought:${i}`)}
              <p class="plan-thought">{body}</p>
            {/each}
            {#each visibleBlocks as block (block.key)}
              {#if block.seg}
                {@const seg = block.seg}
                {@const filePath = seg.path && FILE_OPEN_ACTIONS.has(seg.name) ? seg.path : ''}
                {@const hasDiff = !!(
                  filePath &&
                  (seg.name === 'create_file' || seg.name === 'edit_file') &&
                  turnId &&
                  agentTurnDiff(turnId, filePath)
                )}
                {#if group.kind === 'switch'}
                  {@const Icon = actionIcon(seg.name)}
                  <div class="file-action-row flat">
                    <span class="action-icon" title={actionTip(seg.name, seg.incomplete)}>
                      <Icon size={14} />
                    </span>
                    <span class="action-path plain">{switchModeStatus(seg.path)}</span>
                  </div>
                {:else if group.kind === 'edit'}
                  {@const Icon = actionIcon(seg.name)}
                  <div class="file-action-row flat">
                    <span class="action-icon" title={actionTip(seg.name, seg.incomplete)}>
                      <Icon size={14} />
                    </span>
                    {#if seg.path}
                      {#if filePath}
                        <button
                          class="action-path"
                          type="button"
                          title={seg.path}
                          onclick={() => onOpenFile(pathToOpen(filePath))}
                        >
                          {seg.path}
                        </button>
                      {:else}
                        <span class="action-path plain" title={seg.path}>{seg.path}</span>
                      {/if}
                    {/if}
                    {#if hasDiff}
                      <button
                        class="icon file-open-btn"
                        type="button"
                        title={$t('chat.activity.showDiff')}
                        aria-label={$t('chat.activity.showDiff')}
                        onclick={() => openReviewedFile(turnId, filePath)}
                      >
                        <GitCompare size={14} />
                      </button>
                    {/if}
                  </div>
                {:else}
                  {@const Icon = actionIcon(seg.name)}
                  <div class="file-action-row">
                    <details class="xml-block action">
                      <summary aria-label={actionTip(seg.name, seg.incomplete)}>
                        <span class="action-icon" title={actionTip(seg.name, seg.incomplete)}>
                          <Icon size={14} />
                        </span>
                        {#if seg.path}
                          {#if filePath}
                            <button
                              class="action-path"
                              type="button"
                              title={seg.path}
                              onclick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onOpenFile(pathToOpen(filePath));
                              }}
                            >
                              {seg.path}
                            </button>
                          {:else if seg.name === 'search_code'}
                            {@const search = searchQueryLabel(seg.attrs)}
                            <span class="action-path plain" title={search.title || seg.path}>
                              {search.query || seg.path}
                            </span>
                          {:else if seg.name === 'db' && dbClientSession}
                            {@const sql = dbQueryText(seg.attrs, seg.body)}
                            {#if sql}
                              <button
                                class="action-path"
                                type="button"
                                title={sql}
                                onclick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  openReviewedSql(sql);
                                }}
                              >
                                {seg.path}
                              </button>
                            {:else}
                              <span class="action-path plain" title={seg.path}>{seg.path}</span>
                            {/if}
                          {:else if DIR_REVEAL_ACTIONS.has(seg.name) && seg.path !== './'}
                            <button
                              class="action-path"
                              type="button"
                              title={seg.path}
                              onclick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                void revealTreePath(seg.path ?? '');
                              }}
                            >
                              {seg.path}
                            </button>
                          {:else if seg.name === 'run_command' && isDesktop()}
                            <button
                              class="action-path"
                              type="button"
                              title={seg.path}
                              onclick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                void openReviewedCommand(seg.path ?? '');
                              }}
                            >
                              {seg.path}
                            </button>
                          {:else}
                            <span class="action-path plain" title={seg.path}>{seg.path}</span>
                          {/if}
                        {/if}
                      </summary>
                      <pre class="xml-body">{formatActionXml(seg)}</pre>
                    </details>
                  </div>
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
        {@const items = buildAnswerDisplayItems(g.messages, (m) =>
          answerVisibleSegments(m.content, !!m.planReply, isFinalAssistantMessage(m)),
        )}
        {@const groups = buildActivityGroups(items)}
        {@const textItems = textItemsOf(items)}
        {@const streamText = attachStream
          ? textSegments(answerVisibleSegments(streaming, $chatMode === 'plan', true))
          : []}
        {@const activityKey = g.messages.map((m) => m.id).join(',')}
        {@const planThoughts = g.messages.some((m) => m.planReply) ? thoughtBodies(items) : []}
        {@const showActivityToggle =
          (groups.length > 0 || planThoughts.length > 0) && !attachStream && !(g.unfinished && busy)}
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
        {@const showPlanReady =
          !textItems.length &&
          !streamText.length &&
          !!planMsg &&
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
          isExploreOnlyActivity(groups)}
        {#if textItems.length || streamText.length || showActivityToggle || showPlanReady || canViewPlan}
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
                !!g.unfinished,
                planThoughts,
              )}
            {/if}
            {#each textItems as item (item.key)}
              <div class="body" class:final-body={!!item.finalBody}>
                <ChatMessage
                  role="assistant"
                  text={item.body}
                  {onOpenFile}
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
            {#if canViewPlan && viewPlanId}
              <div class="plan-view-actions">
                <button
                  class="btn btn-sm btn-ghost"
                  type="button"
                  onclick={() => openArchivedPlan(viewPlanId)}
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
                  {onOpenFile}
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
          {@const canRetry = !needsLogin && (isProviderHttpErrorStatus(m.errorStatus) || !!m.errorRetryable)}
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
              {#if canRetry}
                <div class="error-actions">
                  <button
                    class="btn btn-sm"
                    type="button"
                    disabled={busy || stopCooldown}
                    onclick={() => void retryError(m.id)}
                  >
                    {$t('chat.error.retry')}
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
          {@const segs = visibleSegments(m.content, !!m.planReply)}
          {@const texts = textSegments(segs)}
          {@const groups = buildActivityGroups(
            buildAnswerDisplayItems(messageWithFollowingTools(m), () => segs),
          )}
          {@const timeLabel = formatMsgTime(m.createdAt)}
          {@const soloThoughts = m.planReply
            ? segs.flatMap((seg) => (seg.kind === 'thought' && seg.body.trim() ? [seg.body.trim()] : []))
            : []}
          {@const showActivityToggle =
            (groups.length > 0 || soloThoughts.length > 0) && !liveTurnIds.has(m.id)}
          {@const activityDefault = !!m.planReply && (soloThoughts.length > 0 || groups.length > 0)}
          {@const activityOpen = activitySectionOpen(m.id, activityDefault)}
          {#if texts.length || (m.planReply && (soloThoughts.length > 0 || groups.length > 0))}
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
                  false,
                  soloThoughts,
                )}
              {/if}
              {#each texts as seg, i (i)}
                <div class="body">
                  <ChatMessage
                    role="assistant"
                    text={seg.body}
                    {onOpenFile}
                    onPickAnswer={
                      canPickAnswer && isFinalAssistantMessage(m) ? pickAnswer : undefined
                    }
                    answersDisabled={busy || stopCooldown}
                  />
                </div>
              {/each}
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
        {:else if m.role === 'user'}
          {@const timeLabel = formatMsgTime(m.createdAt)}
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
                    onclick={() => onOpenFile(path)}
                    onkeydown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenFile(path);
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
                {onOpenFile}
              />
            </div>
            {#if m.imageCaption}
              <details class="activity-group">
                <summary>{$t('chat.vision.caption')}</summary>
                <pre class="vision-caption">{m.imageCaption}</pre>
              </details>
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
        answerVisibleSegments(streaming, $chatMode === 'plan', final),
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
                {onOpenFile}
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
  </div>

  <footer>
    {#each pendingTerminalApprovals as approval (approval.id)}
      <TerminalApprovalCard {approval} />
    {/each}
    <ChatInput
      bind:this={chatInput}
      placeholder={
        $chatMode === 'plan'
          ? $t('chat.input.placeholder.plan')
          : $chatMode === 'ask'
            ? $t('chat.input.placeholder.ask')
            : $t('chat.input.placeholder.agent')
      }
      {onOpenFile}
      {onConfirm}
      {onToast}
      onSubmit={() => void send()}
    />
    <div class="send-row">
      <div class="send-tools">
      {#if httpClientSession || dbClientSession}
        <span class="mode-lock" aria-label={$t('chat.mode.label')}>{isDesktop() ? $t('chat.mode.agentCode') : $t('chat.mode.agent')}</span>
      {:else}
      <PillSelect
        ariaLabel={$t('chat.mode.label')}
        options={MODE_OPTIONS}
        value={$chatMode}
        pulse={modeSwitchPulse}
        onSelect={selectMode}
      />
      {/if}
      <div class="model-tools">
        <PillSelect
          ariaLabel={$t('chat.model.label')}
          value={$activeModelId ?? ''}
          options={[
            { id: '', label: $t('chat.model.none') },
            ...$models.map((m) => ({ id: m.id, label: m.name })),
          ]}
          onSelect={(id) => activeModelId.set(id || null)}
        />
        <span class="preset-mark" title={presetMark.title} aria-label={presetMark.title}>{presetMark.icon}</span>
        <ModelRequestSettings />
        {#if skillsAvailable}
          <SkillsPopover
            pinnedIds={pinnedSkillIds}
            onInsert={(skill) => chatInput?.insertSnippet(skillInstruction(skill))}
            onCreate={() =>
              chatInput?.insertSnippet(createSkillPrompt(modelReplyLanguage($activeModel) !== 'en'))}
            onTogglePin={togglePinnedSkill}
          />
        {/if}
      </div>
      </div>
      {#if busy}
        <button class="btn btn-ghost btn-sm send-btn" type="button" onclick={stop} aria-label={$t('chat.send.stop')}>
          <Square size={14} />
          <span class="send-label">{$t('chat.send.stop')}</span>
        </button>
      {:else}
        <button
          class="btn btn-sm send-btn"
          type="button"
          onclick={() => void chatInput?.trySubmit()}
          disabled={!$chatComposer.hasContent || stopCooldown}
          aria-label={$t('chat.send.submit')}
        >
          <Send size={14} />
          <span class="send-label">{$t('chat.send.submit')}</span>
        </button>
      {/if}
    </div>
  </footer>
  <ContextMenu
    open={sessionMenuOpen}
    x={sessionMenuX}
    y={sessionMenuY}
    items={sessionMenuItems}
    onClose={closeSessionMenu}
  />
</div>

<Dialog
  open={promptRejectOpen}
  title={$t('chat.promptReject.title')}
  onClose={() => (promptRejectOpen = false)}
>
  <p class="prompt-reject-text">
    {$t('chat.promptReject.body')}
  </p>
  <div class="prompt-reject-actions">
    <button class="btn" type="button" onclick={() => (promptRejectOpen = false)}>{$t('chat.promptReject.ok')}</button>
  </div>
</Dialog>

<style>
  .chat {
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    flex: 1;
    height: 100%;
    min-height: 0;
    min-width: 0;
    overflow: visible;
    container-type: inline-size;
    container-name: chat-panel;
  }

  .chat:has(.history-find) {
    grid-template-rows: auto auto auto minmax(0, 1fr) auto;
  }

  header {
    display: flex;
    align-items: stretch;
    gap: 0.35rem;
    padding: 0 0.45rem 0 0.35rem;
    border-bottom: 0;
    background-image: linear-gradient(var(--border), var(--border));
    background-size: 100% 1px;
    background-repeat: no-repeat;
    background-position: bottom;
    position: relative;
    z-index: 3;
    min-width: 0;
  }

  header.archive-open {
    z-index: 6;
  }

  header > .icon,
  header > .meta {
    align-self: center;
  }

  .session-bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-width: 0;
    position: relative;
    z-index: 4;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
  }

  .history-find {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    margin: 0.35rem 0.5rem 0;
    padding: 0.15rem 0.35rem 0.15rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
  }

  .history-find:focus-within {
    border-color: var(--accent-hover, var(--accent));
  }

  .history-find input {
    flex: 1;
    min-width: 0;
    padding: 0.3rem 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
  }

  .history-find-count {
    flex: 0 0 auto;
    min-width: 2.6rem;
    text-align: right;
    color: var(--fg-muted);
    font-size: 0.72rem;
    font-variant-numeric: tabular-nums;
  }

  .history-find-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.45rem;
    height: 1.45rem;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .history-find-btn:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .history-find-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .list :global(mark.chat-find) {
    background: var(--chat-find-bg);
    color: #1f2328;
    border-radius: 2px;
    padding: 0;
  }

  .list :global(mark.chat-find-current) {
    background: var(--chat-find-current);
  }

  .session-tabs {
    display: flex;
    align-items: stretch;
    min-width: 0;
    flex: 1;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .session-tabs::-webkit-scrollbar {
    display: none;
  }

  .session-tab {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 0.2rem;
    flex: 0 0 auto;
    width: auto;
    min-width: 5.4rem;
    padding: 0.45rem 0.25rem 0.35rem 0.35rem;
    border: 0;
    border-top: 2px solid transparent;
    border-right: 1px solid var(--border);
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    font: inherit;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  .session-tab.active {
    position: relative;
    z-index: 1;
    border-top-color: var(--accent);
    color: var(--fg);
    background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  }

  .session-tab.named,
  .session-tab.renaming {
    width: auto;
    max-width: 10.5rem;
    min-width: 0;
    overflow: hidden;
    justify-content: flex-start;
  }

  .session-tab.renaming {
    max-width: none;
  }

  .session-tab-label {
    flex: 0 0 auto;
    line-height: 1;
    min-width: 0;
  }

  .session-tab.named .session-tab-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .session-tab-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 1rem;
    height: 1rem;
    margin: 0 0 0 auto;
    padding: 0;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: inherit;
    opacity: 0.55;
    cursor: pointer;
  }

  .session-tab-close:hover,
  .session-tab.active .session-tab-close {
    opacity: 0.85;
  }

  .session-tab-close:hover {
    opacity: 1;
    background: color-mix(in srgb, var(--fg) 12%, transparent);
  }

  .session-tab-rename {
    width: 7.5rem;
    min-width: 0;
    border: 0;
    padding: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: inherit;
    line-height: 1;
    outline: none;
  }

  .session-tab-mark {
    flex-shrink: 0;
    font-size: 0.65rem;
    color: var(--accent);
  }

  .session-tab-pulse {
    flex-shrink: 0;
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 50%;
    background: var(--accent);
    animation: session-pulse 1.2s ease-in-out infinite;
  }

  @keyframes session-pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.35;
      transform: scale(0.7);
    }
  }

  .session-close {
    margin-left: 0.2rem;
  }

  .session-tools {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex-shrink: 0;
    margin-left: auto;
    padding: 0.25rem 0.4rem;
  }

  .session-close-popover {
    right: auto;
    z-index: 70;
  }

  .send-tools {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
  }

  .mode-lock {
    flex-shrink: 0;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--fg-muted);
    padding: 0.2rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: 999px;
  }

  .model-tools {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
  }

  .preset-mark {
    flex-shrink: 0;
    font-size: 0.95rem;
    line-height: 1;
  }

  .meta {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.75rem;
    color: var(--fg-muted);
    min-width: 0;
    flex-shrink: 1;
  }

  .archive-wrap {
    position: relative;
    display: inline-flex;
    flex-shrink: 0;
  }

  .chat-archive-popover {
    position: absolute;
    right: 0;
    top: calc(100% + 0.4rem);
    z-index: 60;
    width: min(18rem, calc(100vw - 2rem));
    max-height: min(20rem, 50vh);
    overflow: auto;
    padding: 0.35rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: var(--shadow);
  }

  .chat-archive-popover ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .chat-archive-item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.1rem;
    width: 100%;
    min-width: 0;
    text-align: left;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    border-radius: 6px;
    padding: 0.4rem 0.5rem;
    cursor: pointer;
  }

  .chat-archive-item:hover {
    background: var(--accent-muted);
  }

  .chat-archive-title {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.8rem;
    line-height: 1.3;
  }

  .chat-archive-date {
    font-size: 0.7rem;
    color: var(--fg-muted);
  }

  .chat-archive-empty {
    margin: 0;
    padding: 0.45rem 0.5rem;
    font-size: 0.75rem;
    color: var(--fg-muted);
  }

  .actions-wide {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    flex-shrink: 0;
  }

  .actions-compact {
    position: relative;
    flex-shrink: 0;
  }

  .actions-compact.clear-wrap {
    display: none;
  }

  .actions-menu {
    z-index: 50;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 11rem;
    padding: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg-elevated, var(--bg));
    box-shadow: var(--shadow);
    outline: none;
  }

  .actions-menu-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4rem 0.55rem;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.8rem;
    color: var(--fg);
  }

  .actions-menu-item[data-highlighted] {
    background: var(--accent-muted);
  }

  .icon {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    display: inline-flex;
    padding: 0.2rem;
  }

  .icon.active {
    color: var(--fg);
  }

  .clear-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .clear-confirm-popover {
    position: absolute;
    right: 0;
    top: calc(100% + 0.4rem);
    z-index: 60;
    width: max-content;
    min-width: 11rem;
    padding: 0.55rem 0.7rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: var(--shadow);
    font-size: 0.72rem;
    line-height: 1.45;
    font-family: var(--font-sans, system-ui, sans-serif);
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .clear-confirm-text {
    margin: 0;
    color: var(--fg);
  }

  .clear-confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.35rem;
  }

  @container chat-panel (max-width: 400px) {
    header {
      gap: 0.25rem;
      padding: 0 0.35rem 0 0.25rem;
    }

    .actions-wide {
      display: none;
    }

    .actions-compact.clear-wrap {
      display: inline-flex;
    }

  }

  .list {
    min-width: 0;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    overflow-anchor: none;
    padding: 0.75rem;
  }

  .list-inner {
    display: flex;
    flex-direction: column;
    gap: 0.65rem;
    min-width: 0;
  }

  .list:focus {
    outline: none;
  }

  .list:focus-visible {
    outline: 1px solid var(--accent);
    outline-offset: -1px;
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
    overflow-x: auto;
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

  .file-action-row > .xml-block {
    flex: 1;
    min-width: 0;
  }

  .file-open-btn {
    flex-shrink: 0;
  }

  .xml-block {
    margin: 0.25rem 0 0.5rem;
    font-size: 0.82rem;
    color: var(--fg-muted);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0.35rem 0.5rem;
    background: color-mix(in srgb, var(--bg) 80%, var(--accent-muted));
  }

  .xml-block.action {
    margin: 0.15rem 0 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: none;
  }

  .xml-block summary {
    cursor: pointer;
    font-weight: 500;
    color: var(--fg-muted);
  }

  .xml-block.action > summary {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
    margin: 0 -0.25rem;
    padding: 0.12rem 0.25rem;
    border-radius: 4px;
    list-style: none;
  }

  .xml-block.action > summary:hover {
    background: color-mix(in srgb, var(--fg) 8%, transparent);
  }

  .xml-block.action > summary::-webkit-details-marker {
    display: none;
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

  button.action-path {
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    font-weight: 500;
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .action-path.plain {
    color: var(--fg-muted);
    text-decoration: none;
    cursor: default;
  }

  .xml-body {
    white-space: pre-wrap;
    margin-top: 0.35rem;
    line-height: 1.4;
    color: var(--fg-muted);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    max-height: 200px;
    max-width: 100%;
    overflow: auto;
  }

  .tool {
    font-size: 0.8rem;
    color: var(--fg-muted);
    border: 1px dashed var(--border);
    border-radius: 8px;
    padding: 0.35rem 0.5rem;
  }

  .tool.nested {
    margin: 0.25rem 0 0.5rem;
    border-style: solid;
    background: color-mix(in srgb, var(--bg) 90%, var(--border));
  }

  .tool pre {
    white-space: pre-wrap;
    margin: 0.4rem 0 0;
    max-height: 160px;
    max-width: 100%;
    overflow: auto;
    font-size: 0.75rem;
  }

  footer {
    border-top: 1px solid var(--border);
    padding: 0.65rem;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .send-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .send-label {
    display: none;
  }

  @media (max-width: 960px) {
    .panel-hide {
      display: none;
    }
  }

  .send-btn {
    margin-left: auto;
    gap: 0;
    padding: 0;
    width: 2rem;
    height: 2rem;
    min-width: 2rem;
    min-height: 2rem;
    border-radius: 999px;
  }

  .token-balance {
    font-size: 0.75rem;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
    font-family: var(--font-mono, ui-monospace, monospace);
    white-space: nowrap;
    line-height: 1.2;
    flex-shrink: 0;
  }

  .context-ring {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
    border-radius: 999px;
    line-height: 0;
  }

  .context-ring:focus-visible {
    outline: 1px solid var(--border);
    outline-offset: 2px;
  }

  .context-ring-track,
  .context-ring-fill {
    fill: none;
    stroke-width: 2.25;
    stroke-linecap: round;
  }

  .context-ring-track {
    stroke: color-mix(in srgb, var(--fg-muted) 32%, transparent);
  }

  .context-ring-fill {
    stroke: var(--accent);
  }

  .context-ring.warn .context-ring-fill {
    stroke: #c9a227;
  }

  .context-ring.danger .context-ring-fill {
    stroke: #c44;
  }

  .context-ring.over .context-ring-fill {
    stroke: var(--danger);
  }

  .context-stats {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .context-stats-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    border-radius: 4px;
    line-height: 0;
  }

  .context-stats-btn:hover,
  .context-stats-btn:focus-visible,
  .context-stats-btn.active {
    color: var(--fg);
  }

  .context-stats-btn:focus-visible {
    outline: 1px solid var(--border);
    outline-offset: 2px;
  }

  .context-stats-popover {
    position: absolute;
    right: 0;
    left: auto;
    top: calc(100% + 0.4rem);
    z-index: 30;
    width: min(24rem, calc(100vw - 2rem));
    min-width: 16rem;
    max-width: 24rem;
    padding: 0.6rem 0.75rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: var(--shadow);
    font-size: 0.72rem;
    line-height: 1.45;
    font-family: var(--font-sans, system-ui, sans-serif);
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .context-stats-details-toggle {
    appearance: none;
    -webkit-appearance: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    margin: 0;
    padding: 0.25rem 0 0;
    border: none;
    border-radius: 0;
    border-top: 1px solid var(--border);
    background: transparent;
    box-shadow: none;
    color: var(--fg-muted);
    font: inherit;
    line-height: inherit;
    cursor: pointer;
    text-align: left;
  }

  .context-stats-details-toggle:hover,
  .context-stats-details-toggle:focus-visible {
    color: var(--fg);
  }

  .context-stats-sections {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding-top: 0.2rem;
    border-top: 1px solid var(--border);
  }

  .history-token-stats {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding-top: 0.35rem;
    border-top: 1px solid var(--border);
  }

  .history-token-head {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .history-token-sums {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .history-token-ring {
    flex: none;
  }

  .history-token-track,
  .history-token-arc {
    fill: none;
    stroke-width: 4;
  }

  .history-token-track {
    stroke: var(--border);
  }

  .history-token-slices {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .history-token-label {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .history-token-swatch {
    width: 0.45rem;
    height: 0.45rem;
    border-radius: 50%;
    flex: none;
  }

  .context-stats-section {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .context-stats-items {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    padding-left: 0.55rem;
  }

  .context-stats-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    color: var(--fg-muted);
  }

  .context-stats-row.item {
    font-size: 0.68rem;
  }

  .context-stats-item-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono, ui-monospace, monospace);
  }

  .context-stats-row.total {
    margin-top: 0;
    padding-top: 0;
    border-top: none;
    color: var(--fg);
    font-weight: 600;
  }

  .context-stats-value {
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
    font-family: var(--font-mono, ui-monospace, monospace);
    color: var(--fg);
  }

  .context-help {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .context-help-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    border-radius: 4px;
    line-height: 0;
  }

  .context-help-btn.over {
    color: var(--danger);
  }

  .context-help-btn:hover,
  .context-help-btn:focus-visible,
  .context-help-btn.active {
    color: var(--fg);
  }

  .context-help-btn.over:hover,
  .context-help-btn.over:focus-visible,
  .context-help-btn.over.active {
    color: color-mix(in srgb, var(--danger) 85%, white);
  }

  .context-help-btn:focus-visible {
    outline: 1px solid var(--border);
    outline-offset: 2px;
  }

  .context-help-popover {
    position: absolute;
    right: 0;
    left: auto;
    top: calc(100% + 0.4rem);
    z-index: 20;
    width: max-content;
    max-width: 380px;
    max-height: min(70vh, 420px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0.65rem 0.75rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    color: var(--fg);
    box-shadow: var(--shadow);
    font-size: 0.72rem;
    line-height: 1.4;
    font-family: var(--font-sans, system-ui, sans-serif);
    font-variant-numeric: normal;
  }

  .context-help-title {
    display: block;
    margin-bottom: 0.4rem;
    font-weight: 600;
    font-size: 0.78rem;
  }

  .context-help-intro,
  .context-help-section p,
  .context-help-tip p,
  .context-help-status {
    margin: 0;
    color: var(--fg-muted);
  }

  .context-help-intro {
    margin-bottom: 0.55rem;
  }

  .context-help-sections {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }

  .context-help-section strong,
  .context-help-tip strong {
    display: block;
    margin-bottom: 0.15rem;
    font-weight: 600;
  }

  .context-help-tip {
    margin-top: 0.55rem;
    padding-top: 0.45rem;
    border-top: 1px solid var(--border);
  }

  .prompt-reject-text {
    margin: 0 0 1rem;
    color: var(--fg-muted);
    line-height: 1.45;
    font-size: 0.92rem;
  }

  .prompt-reject-actions {
    display: flex;
    justify-content: flex-end;
  }
</style>
