<script lang="ts">
  import {
    automationRunRequest,
    type AutomationRunRequest,
  } from '../lib/automation/prefs';
  import { buildEditorContext, type AutomationEditorContext } from '../lib/automation/editor-context';
  import { runAutomationScript } from '../lib/automation/run';
  import { reportToastError, type ToastHandler } from '../lib/toast';
  import AutomationRunDialog from './AutomationRunDialog.svelte';
  import { t } from '../lib/i18n';

  let { onToast }: { onToast: ToastHandler } = $props();

  let pending = $state<AutomationRunRequest | null>(null);
  let dialogOpen = $state(false);
  let busy = $state(false);

  $effect(() => {
    const req = $automationRunRequest;
    if (!req) return;
    automationRunRequest.set(null);
    void handleRequest(req);
  });

  async function resolveEditorContext(req: AutomationRunRequest): Promise<AutomationEditorContext> {
    if (req.editorContext) return req.editorContext;
    if (req.kind !== 'file') {
      return {
        currentSelectionText: '',
        currentCaretLineText: '',
        currentClass: '',
        currentMethod: '',
        caretIndex: -1,
      };
    }
    return buildEditorContext(req.path);
  }

  async function handleRequest(req: AutomationRunRequest) {
    if (req.script.params.length === 0) {
      await execute(req, {});
      return;
    }
    pending = req;
    dialogOpen = true;
  }

  async function execute(req: AutomationRunRequest, params: Record<string, string>) {
    busy = true;
    try {
      const editorContext = await resolveEditorContext(req);
      const outcome = await runAutomationScript({
        script: req.script,
        projectDir: req.path,
        kind: req.kind,
        params,
        editorContext,
      });
      if (outcome.kind === 'toast') onToast(outcome.message);
      dialogOpen = false;
      pending = null;
    } catch (e) {
      reportToastError(onToast, e);
      dialogOpen = false;
      pending = null;
    } finally {
      busy = false;
    }
  }
</script>

<AutomationRunDialog
  open={dialogOpen}
  title={pending ? $t('modules.automation.runNamed', { name: pending.script.name }) : $t('modules.automation.runTitle')}
  askTarget={false}
  targetPath={pending?.path ?? ''}
  params={pending?.script.params ?? []}
  {busy}
  onClose={() => {
    if (busy) return;
    dialogOpen = false;
    pending = null;
  }}
  onConfirm={(payload) => {
    if (!pending) return;
    void execute(pending, payload.params);
  }}
/>
