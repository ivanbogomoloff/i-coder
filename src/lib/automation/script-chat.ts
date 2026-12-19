import { get, writable } from 'svelte/store';
import { applySearchReplace, parseSearchReplaceHunks } from '../agent/file-protocol';
import type { AutomationLang, AutomationParam, AutomationScope } from './prefs';

/** Live inline-script form. The chat tab writes here; the form copies the text. */
export type AutomationScriptBuffer = {
  formKey: string;
  script: string;
  lang: AutomationLang;
  name: string;
  target: string;
  scope: AutomationScope;
  params: AutomationParam[];
  extensions: string;
  showInEditor: boolean;
  button: boolean;
  /** Bumped only when the agent replaces `script`. The form copies text on that change. */
  revision: number;
};

export const automationScriptBuffer = writable<AutomationScriptBuffer | null>(null);

export function readAutomationScriptBuffer(): AutomationScriptBuffer | null {
  return get(automationScriptBuffer);
}

export function publishAutomationScriptBuffer(
  next: Omit<AutomationScriptBuffer, 'revision'>,
): void {
  automationScriptBuffer.update((prev) => {
    const sameForm = prev?.formKey === next.formKey;
    const revision = sameForm ? prev.revision : 0;
    if (
      sameForm &&
      prev.script === next.script &&
      prev.lang === next.lang &&
      prev.name === next.name &&
      prev.target === next.target &&
      prev.scope === next.scope &&
      prev.extensions === next.extensions &&
      prev.showInEditor === next.showInEditor &&
      prev.button === next.button &&
      JSON.stringify(prev.params) === JSON.stringify(next.params)
    ) {
      return prev;
    }
    return { ...next, revision };
  });
}

export function clearAutomationScriptBuffer(formKey?: string): void {
  automationScriptBuffer.update((prev) => {
    if (!prev) return prev;
    if (formKey && prev.formKey !== formKey) return prev;
    return null;
  });
}

export function rebindAutomationScriptBuffer(from: string, to: string): void {
  if (!from || !to || from === to) return;
  automationScriptBuffer.update((prev) => (prev?.formKey === from ? { ...prev, formKey: to } : prev));
}

function unwrapBody(body: string): string {
  return body.replace(/\r\n/g, '\n').replace(/^\n/, '').replace(/\n$/, '');
}

/**
 * Apply `<edit_script>` to the open inline form.
 * SEARCH/REPLACE hunks edit the current text. A body without SEARCH replaces the whole script.
 */
export function applyAutomationScriptEdit(
  formKey: string,
  body: string,
): { ok: true; script: string } | { ok: false; error: string } {
  const buf = get(automationScriptBuffer);
  if (!buf || buf.formKey !== formKey) {
    return {
      ok: false,
      error:
        'Error (edit_script): the automation script form is closed or another script is open. Open that script form and retry.',
    };
  }
  const text = unwrapBody(body);
  const hasSearch = /<<<<<<<\s*SEARCH/.test(text);
  let next = buf.script;
  if (hasSearch) {
    const hunks = parseSearchReplaceHunks(text);
    if (!hunks.length) {
      return {
        ok: false,
        error:
          'Error (edit_script): SEARCH/REPLACE hunks were not found. Use <<<<<<< SEARCH / ======= / >>>>>>> REPLACE, or send the whole script with no SEARCH marker.',
      };
    }
    try {
      for (const hunk of hunks) {
        next = applySearchReplace(next, hunk.search, hunk.replace);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `Error (edit_script): ${detail}` };
    }
  } else {
    next = text;
  }
  automationScriptBuffer.set({ ...buf, script: next, revision: buf.revision + 1 });
  return { ok: true, script: next };
}

/** Snapshot lines for `<ide_context>`. Empty when this chat is not an automation-script tab. */
export function formatAutomationScriptSnapshot(formKey: string): string {
  const buf = get(automationScriptBuffer);
  if (!buf || buf.formKey !== formKey) {
    return [
      'Automation script form: closed, or a different script is open.',
      'The script body cannot be edited until that inline form is open again.',
    ].join('\n');
  }
  const params = buf.params
    .filter((item) => item.key.trim())
    .map((item) => `${item.key.trim()}=${item.value}`)
    .join(', ');
  return [
    'Automation script (live form, not a project file):',
    `Name: ${buf.name.trim() || '(unnamed)'}`,
    `Language: ${buf.lang}`,
    `Target path: ${buf.target.trim() || '(project root)'}`,
    `Scope: ${buf.scope}`,
    buf.scope === 'extensions' ? `Extensions: ${buf.extensions.trim() || '(none)'}` : '',
    `Parameters: ${params || '(none)'}`,
    `Show in editor: ${buf.showInEditor ? 'yes' : 'no'}`,
    `Header button: ${buf.button ? 'yes' : 'no'}`,
    'Script:',
    buf.script,
  ]
    .filter(Boolean)
    .join('\n');
}
