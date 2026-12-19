import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionStatus,
  currentCompletions,
  pickedCompletion,
  selectedCompletionIndex,
  setSelectedCompletion,
  startCompletion,
  type CompletionContext,
  type CompletionSource,
} from '@codemirror/autocomplete';
import { Annotation, Compartment, StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { generateText } from 'ai';
import { get } from 'svelte/store';
import {
  chatCompletions,
  llamaCppRawCompletion,
  ollamaRawGenerate,
  readChatJson,
  usesLlamaCppRawCompletion,
  usesOllamaRawGenerate,
} from '../llm/client';
import { createProxyModel } from '../llm/provider';
import { sdkMaxRetries } from '../llm/rate-policy';
import { models } from '../stores/app';
import { emitToast } from '../toast';
import { isIcoderFamily, type EditorPaneId, type LlmModel } from '../types';
import { languageIdForPath } from '../treesitter/languages';
import { autocompletePrefs } from './ai-complete-prefs';
import { aiCompleteEnabled, aiCompleteKey } from './ai-complete-session';

export const AI_COMPLETE_MAX_TOKENS = 256;
export const AI_COMPLETE_UNCONFIGURED =
  'В настройках проекта не настроено ни одной модели для автокомплита';

const PREFIX_CHARS = 4000;
const SUFFIX_CHARS = 1000;
const OFFER_LABEL = 'Сгенерировать код';
const LOADING_LABEL = 'Генерация…';

const SYSTEM_PROMPT = [
  'You are a code completion engine.',
  'Output only the code to insert at the cursor.',
  'No markdown fences, no quotes, no explanation.',
  'Do not repeat text that is already before the cursor.',
  'Continue the current statement.',
  'Prefer a short completion: the rest of the current line or the current block, at most 15 lines.',
  'If there is nothing useful to add, output an empty response.',
].join(' ');

let errorToastShown = false;

export function resetAiCompleteErrorToast(): void {
  errorToastShown = false;
}

function toastOnce(message: string, variant?: 'error'): void {
  if (errorToastShown) return;
  errorToastShown = true;
  emitToast(message, variant ? { variant } : undefined);
}

/** Model selected in project settings, if it still exists in «ИИ Модели». */
export function configuredAutocompleteModel(): LlmModel | null {
  const id = get(autocompletePrefs).modelId;
  if (!id) return null;
  return get(models).find((model) => model.id === id) ?? null;
}

/** Drop a markdown fence when the whole reply is one fenced block. Keep leading indentation. */
export function sanitizeCompletion(raw: string): string {
  let text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const fenced = text.match(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/);
  if (fenced) text = fenced[1] ?? '';
  if (!text.trim()) return '';
  return text.replace(/\s+$/, '');
}

/**
 * Drop a prefix the model echoed: the whole context before the cursor, or the current line.
 * Returns '' when nothing new remains.
 */
export function stripEchoedPrefix(completion: string, before: string): string {
  let text = completion;
  if (before && text.startsWith(before)) text = text.slice(before.length);
  const line = before.slice(before.lastIndexOf('\n') + 1);
  if (line && text.startsWith(line)) text = text.slice(line.length);
  return text.trim() ? text : '';
}

/** Text still to insert after the user typed `typed` of the suggestion. Null when it no longer matches. */
export function remainingCompletion(full: string, typed: string): string | null {
  if (!full.startsWith(typed)) return null;
  const rest = full.slice(typed.length);
  return rest ? rest : null;
}

function completionPrompt(path: string, before: string, after: string): string {
  const language = languageIdForPath(path) ?? 'text';
  return [
    `File: ${path}`,
    `Language: ${language}`,
    '',
    '<code_before>',
    before,
    '</code_before>',
    '<code_after>',
    after,
    '</code_after>',
  ].join('\n');
}

/** Qwen fill-in-the-middle markers. Order is prefix, then suffix, then middle. */
export const QWEN_FIM_STOP = [
  '<|endoftext|>',
  '<|fim_pad|>',
  '<|file_sep|>',
  '<|repo_name|>',
  '<|fim_middle|>',
  '<|im_end|>',
  '<|im_start|>',
  '<code_before>',
] as const;

export function qwenFimPrompt(path: string, before: string, after: string): string {
  return `<|fim_prefix|><|file_sep|>${path}\n${before}<|fim_suffix|>${after}<|fim_middle|>`;
}

export type AutocompleteTransport = 'ollama-raw' | 'llamacpp-raw' | 'native' | 'openai-chat';

/** Which HTTP shape one autocomplete call uses. FIM on Ollama and llama.cpp stays on their native routes. */
export function autocompleteTransport(model: LlmModel, fim: boolean): AutocompleteTransport {
  if (fim && usesOllamaRawGenerate(model)) return 'ollama-raw';
  if (fim && usesLlamaCppRawCompletion(model)) return 'llamacpp-raw';
  if (model.provider === 'anthropic' || model.provider === 'gemini') return 'native';
  return 'openai-chat';
}

/** User message for one autocomplete call. FIM models do not get the XML scaffold. */
export function completionUserContent(
  fim: boolean,
  path: string,
  before: string,
  after: string,
): string {
  return fim ? qwenFimPrompt(path, before, after) : completionPrompt(path, before, after);
}

/** Drop the model echo from the first Qwen stop marker onward. */
export function trimFimStops(raw: string, stops: readonly string[] = QWEN_FIM_STOP): string {
  let cut = raw.length;
  for (const stop of stops) {
    if (!stop) continue;
    const at = raw.indexOf(stop);
    if (at >= 0 && at < cut) cut = at;
  }
  return raw.slice(0, cut);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

type AiPhase =
  | { kind: 'loading'; id: number; pos: number }
  | { kind: 'ready'; id: number; pos: number; text: string };

const setAiPhase = StateEffect.define<AiPhase | null>();
/** Close the list when a generation ends without a suggestion to accept. */
const aiGenerateClose = Annotation.define<true>();

const aiGenerateField = StateField.define<AiPhase | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setAiPhase)) return effect.value;
    }
    if (!value) return null;
    // Typing or an explicit cursor move drops the in-flight suggestion.
    // `Transaction.selection` is set only when the transaction sets it itself.
    if (tr.docChanged || tr.selection) return null;
    return value;
  },
});

/** Swaps the ordinary list for the spinner or the code window. Shared token, per-editor slot. */
const aiAutocompleteCompartment = new Compartment();

type Inflight = { id: number; abort: AbortController };

const inflight = new WeakMap<EditorView, Inflight>();
let generationSeq = 0;

function isCurrent(view: EditorView, id: number): boolean {
  return inflight.get(view)?.id === id && view.dom.isConnected;
}

/** Stop the request. Does not touch editor state. */
export function abortAiGeneration(view: EditorView): void {
  const job = inflight.get(view);
  if (!job) return;
  job.abort.abort();
  inflight.delete(view);
}

/**
 * Stop the request and leave the ordinary list.
 * An open popup is closed so a stale «Сгенерировать код» row does not linger.
 */
export function cancelAiGeneration(view: EditorView): void {
  abortAiGeneration(view);
  if (!view.dom.isConnected) return;
  if (view.state.field(aiGenerateField, false)) {
    view.dispatch({
      effects: setAiPhase.of(null),
      annotations: aiGenerateClose.of(true),
    });
    return;
  }
  closeCompletion(view);
}

function publish(view: EditorView, id: number, text: string | null): void {
  if (!isCurrent(view, id)) return;
  inflight.delete(view);
  const phase = view.state.field(aiGenerateField, false);
  const head = view.state.selection.main.head;
  if (!text || !phase || phase.kind !== 'loading' || phase.id !== id || phase.pos !== head) {
    view.dispatch({
      effects: setAiPhase.of(null),
      annotations: aiGenerateClose.of(true),
    });
    return;
  }
  view.dispatch({
    effects: setAiPhase.of({ kind: 'ready', id, pos: phase.pos, text }),
  });
}

function beginGeneration(view: EditorView, path: string, pos: number): void {
  const model = configuredAutocompleteModel();
  if (!model) {
    toastOnce(AI_COMPLETE_UNCONFIGURED);
    closeCompletion(view);
    return;
  }
  abortAiGeneration(view);
  const id = ++generationSeq;
  const abort = new AbortController();
  inflight.set(view, { id, abort });
  const before = view.state.sliceDoc(Math.max(0, pos - PREFIX_CHARS), pos);
  const after = view.state.sliceDoc(pos, Math.min(view.state.doc.length, pos + SUFFIX_CHARS));
  closeCompletion(view);
  view.dispatch({ effects: setAiPhase.of({ kind: 'loading', id, pos }) });
  void requestCompletion(view, path, id, abort, model, before, after);
}

async function requestNativeCompletion(
  model: LlmModel,
  system: string,
  user: string,
  signal: AbortSignal,
): Promise<string> {
  const llm = await createProxyModel(model, 'ask', '', undefined, undefined, {
    skipModelRequest: true,
  });
  const result = await generateText({
    model: llm,
    abortSignal: signal,
    ...(sdkMaxRetries(model) === 0 ? { maxRetries: 0 } : {}),
    maxOutputTokens: AI_COMPLETE_MAX_TOKENS,
    temperature: 0,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  });
  return result.text;
}

async function requestChatCompletion(
  model: LlmModel,
  path: string,
  before: string,
  after: string,
  icoder: boolean,
  signal: AbortSignal,
): Promise<string> {
  if (autocompleteTransport(model, false) === 'native') {
    return requestNativeCompletion(model, SYSTEM_PROMPT, completionPrompt(path, before, after), signal);
  }
  const res = await chatCompletions({
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: completionPrompt(path, before, after) },
    ],
    stream: false,
    signal,
    maxTokens: AI_COMPLETE_MAX_TOKENS,
    temperature: icoder ? undefined : 0,
    headers: icoder
      ? {
          'X-ICoder-Mode': 'complete',
          'X-ICoder-Thinking': '0',
          'X-ICoder-Temperature': '0',
        }
      : undefined,
  });
  const { content } = await readChatJson(res);
  return content;
}

async function requestFimCompletion(
  model: LlmModel,
  path: string,
  before: string,
  after: string,
  signal: AbortSignal,
): Promise<string> {
  const prompt = qwenFimPrompt(path, before, after);
  const transport = autocompleteTransport(model, true);
  if (transport === 'ollama-raw') {
    return ollamaRawGenerate({
      model,
      prompt,
      numPredict: AI_COMPLETE_MAX_TOKENS,
      temperature: 0,
      stop: [...QWEN_FIM_STOP],
      signal,
    });
  }
  if (transport === 'llamacpp-raw') {
    return llamaCppRawCompletion({
      model,
      prompt,
      numPredict: AI_COMPLETE_MAX_TOKENS,
      temperature: 0,
      stop: [...QWEN_FIM_STOP],
      signal,
    });
  }
  if (transport === 'native') {
    return requestNativeCompletion(model, SYSTEM_PROMPT, prompt, signal);
  }
  const icoder = isIcoderFamily(model.provider);
  const res = await chatCompletions({
    model,
    messages: [{ role: 'user', content: prompt }],
    stream: false,
    signal,
    maxTokens: AI_COMPLETE_MAX_TOKENS,
    temperature: icoder ? undefined : 0,
    stop: [...QWEN_FIM_STOP],
    headers: icoder
      ? {
          'X-ICoder-Mode': 'complete',
          'X-ICoder-Thinking': '0',
          'X-ICoder-Temperature': '0',
        }
      : undefined,
  });
  const { content } = await readChatJson(res);
  return content;
}

/**
 * Same completion the editor inserts, for a plain textarea.
 * `before` / `after` are the text around the caret, or around a selection that will be replaced.
 */
export async function generateCodeAtCursor(
  path: string,
  before: string,
  after: string,
  signal?: AbortSignal,
): Promise<string> {
  const model = configuredAutocompleteModel();
  if (!model) throw new Error(AI_COMPLETE_UNCONFIGURED);
  const prefix = before.slice(-PREFIX_CHARS);
  const suffix = after.slice(0, SUFFIX_CHARS);
  const abort = signal ?? new AbortController().signal;
  const icoder = isIcoderFamily(model.provider);
  const fim = model.fimSupport === true;
  const content = fim
    ? await requestFimCompletion(model, path, prefix, suffix, abort)
    : await requestChatCompletion(model, path, prefix, suffix, icoder, abort);
  return stripEchoedPrefix(sanitizeCompletion(fim ? trimFimStops(content) : content), prefix);
}

async function requestCompletion(
  view: EditorView,
  path: string,
  id: number,
  abort: AbortController,
  model: LlmModel,
  before: string,
  after: string,
): Promise<void> {
  const icoder = isIcoderFamily(model.provider);
  const fim = model.fimSupport === true;
  try {
    const content = fim
      ? await requestFimCompletion(model, path, before, after, abort.signal)
      : await requestChatCompletion(model, path, before, after, icoder, abort.signal);
    if (!isCurrent(view, id)) return;
    const text = stripEchoedPrefix(sanitizeCompletion(fim ? trimFimStops(content) : content), before);
    if (!text) {
      publish(view, id, null);
      return;
    }
    errorToastShown = false;
    publish(view, id, text);
  } catch (error) {
    if (!isCurrent(view, id) || isAbortError(error)) return;
    const message = error instanceof Error && error.message ? error.message : 'Не удалось получить автокомплит';
    toastOnce(message, 'error');
    publish(view, id, null);
  }
}

/** Last row of the ordinary list. Does not call the model until it is accepted. */
export function aiGenerateOffer(path: string, pane: EditorPaneId): CompletionSource {
  return (context) => {
    if (!get(aiCompleteEnabled).has(aiCompleteKey(pane, path))) return null;
    if (!configuredAutocompleteModel()) return null;
    if (context.state.field(aiGenerateField, false)) return null;
    const selection = context.state.selection.main;
    if (selection.from !== selection.to) return null;
    const pos = context.pos;
    return {
      from: pos,
      to: pos,
      options: [
        {
          label: OFFER_LABEL,
          type: 'ai-offer',
          // Empty span matches any label. A large negative boost keeps the row after real suggestions.
          boost: -1e9,
          apply(view) {
            const sel = view.state.selection.main;
            if (sel.from !== sel.to) {
              closeCompletion(view);
              return;
            }
            beginGeneration(view, path, sel.head);
          },
        },
      ],
    };
  };
}

function phaseAtCursor(context: CompletionContext, kind: AiPhase['kind']): AiPhase | null {
  const phase = context.state.field(aiGenerateField, false);
  if (!phase || phase.kind !== kind || phase.pos !== context.pos) return null;
  return phase;
}

const loadingSource: CompletionSource = (context) => {
  const phase = phaseAtCursor(context, 'loading');
  if (!phase) return null;
  return {
    from: phase.pos,
    to: phase.pos,
    filter: false,
    options: [
      {
        label: LOADING_LABEL,
        type: 'ai-loading',
        apply: () => {},
      },
    ],
  };
};

const readySource: CompletionSource = (context) => {
  const phase = phaseAtCursor(context, 'ready');
  if (!phase || phase.kind !== 'ready') return null;
  return {
    from: phase.pos,
    to: phase.pos,
    filter: false,
    options: [
      {
        label: 'ai',
        apply: phase.text,
        detail: phase.text,
        type: 'ai-code',
      },
    ],
  };
};

function loadingAutocomplete(): Extension {
  return autocompletion({
    activateOnTyping: false,
    override: [loadingSource],
    icons: false,
    addToOptions: [
      {
        position: 20,
        render(completion) {
          if (completion.type !== 'ai-loading') return null;
          const spinner = document.createElement('span');
          spinner.className = 'cm-ai-spinner';
          spinner.setAttribute('aria-hidden', 'true');
          return spinner;
        },
      },
    ],
  });
}

function readyAutocomplete(): Extension {
  return autocompletion({
    activateOnTyping: false,
    override: [readySource],
    icons: false,
    maxRenderedOptions: 1,
    tooltipClass: () => 'cm-ai-completion',
    addToOptions: [
      {
        position: 50,
        render(completion) {
          if (completion.type !== 'ai-code') return null;
          const pre = document.createElement('pre');
          pre.className = 'cm-ai-completion-code';
          pre.textContent = completion.detail ?? '';
          return pre;
        },
      },
    ],
  });
}

/** Ordinary list. With the tab mode on, nothing is highlighted until the user chooses a row. */
function idleAutocomplete(aiOn: boolean): Extension {
  return autocompletion(
    aiOn
      ? { activateOnTyping: true, selectOnOpen: false, interactionDelay: 0 }
      : { activateOnTyping: true },
  );
}

export function standardAutocompleteExtension(): Extension {
  return idleAutocomplete(false);
}

function extensionFor(phase: AiPhase | null, aiOn: boolean): Extension {
  if (phase?.kind === 'loading') return loadingAutocomplete();
  if (phase?.kind === 'ready') return readyAutocomplete();
  return idleAutocomplete(aiOn);
}

function aiModeOn(path: string, pane: EditorPaneId): boolean {
  return get(aiCompleteEnabled).has(aiCompleteKey(pane, path));
}

function firstStandardCompletion(view: EditorView): number {
  return currentCompletions(view.state).findIndex((option) => option.label !== OFFER_LABEL);
}

/** When the list has a real suggestion and nothing is highlighted, select that suggestion. */
function selectFirstStandardCompletion(view: EditorView): void {
  if (completionStatus(view.state) !== 'active') return;
  if (selectedCompletionIndex(view.state) != null) return;
  const index = firstStandardCompletion(view);
  if (index < 0) return;
  view.dispatch({ effects: setSelectedCompletion(index) });
}

/**
 * Highlight «Сгенерировать код» without starting a request.
 * A later Tab accepts that row. If a real suggestion is open but not yet
 * highlighted, Tab accepts that suggestion instead.
 */
export function selectAiGenerateOffer(view: EditorView): boolean {
  if (completionStatus(view.state) !== 'active') return false;
  if (selectedCompletionIndex(view.state) != null) return false;
  const standard = firstStandardCompletion(view);
  if (standard >= 0) {
    view.dispatch({ effects: setSelectedCompletion(standard) });
    return acceptCompletion(view);
  }
  const offer = currentCompletions(view.state).findIndex((option) => option.label === OFFER_LABEL);
  if (offer < 0) return false;
  view.dispatch({ effects: setSelectedCompletion(offer) });
  return true;
}

/** Swap the idle list when the tab mode changes and no request is in flight. */
export function applyAiAutocompleteMode(view: EditorView, aiOn: boolean): void {
  if (view.state.field(aiGenerateField, false)) return;
  closeCompletion(view);
  view.dispatch({ effects: aiAutocompleteCompartment.reconfigure(idleAutocomplete(aiOn)) });
}

/** Shows the spinner or the code window, then returns to the ordinary list. */
export function aiGeneratePlugin(path: string, pane: EditorPaneId): Extension {
  return ViewPlugin.fromClass(
    class {
      private signature = 'idle';

      private standardSelectionQueued = false;

      constructor(private readonly view: EditorView) {}

      update(update: ViewUpdate) {
        this.scheduleStandardSelection();
        const next = update.state.field(aiGenerateField);
        const signature = !next
          ? 'idle'
          : next.kind === 'ready'
            ? `ready:${next.id}:${next.text}`
            : `loading:${next.id}`;
        if (signature === this.signature) return;
        if (!next) abortAiGeneration(this.view);
        const close = update.transactions.some(
          (tr) => tr.annotation(aiGenerateClose) === true || tr.annotation(pickedCompletion) != null,
        );
        this.signature = signature;
        const id = next?.id ?? 0;
        queueMicrotask(() => this.sync(id, close));
      }

      destroy() {
        abortAiGeneration(this.view);
      }

      private scheduleStandardSelection() {
        if (this.standardSelectionQueued || !aiModeOn(path, pane)) return;
        if (this.view.state.field(aiGenerateField)) return;
        this.standardSelectionQueued = true;
        queueMicrotask(() => {
          this.standardSelectionQueued = false;
          const view = this.view;
          if (!view.dom.isConnected || view.state.field(aiGenerateField)) return;
          if (!aiModeOn(path, pane)) return;
          selectFirstStandardCompletion(view);
        });
      }

      private sync(id: number, close: boolean) {
        const view = this.view;
        if (!view.dom.isConnected) return;
        const current = view.state.field(aiGenerateField, false);
        if ((current?.id ?? 0) !== id) return;
        // The tooltip captures its renderer when it is created. Close it before
        // swapping the source so the spinner and the code window get their own.
        const on = aiModeOn(path, pane);
        closeCompletion(view);
        view.dispatch({ effects: aiAutocompleteCompartment.reconfigure(extensionFor(current, on)) });
        if (current) {
          startCompletion(view);
          return;
        }
        if (!close && on) startCompletion(view);
      }
    },
  );
}

/** Ordinary autocomplete, plus the field that swaps in the spinner and the code window. */
export function aiAutocompleteExtensions(path: string, pane: EditorPaneId): Extension[] {
  return [
    aiGenerateField,
    aiAutocompleteCompartment.of(idleAutocomplete(aiModeOn(path, pane))),
    aiGeneratePlugin(path, pane),
  ];
}
