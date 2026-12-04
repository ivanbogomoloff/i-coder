<script lang="ts">
  import { EditorState, StateField } from '@codemirror/state';
  import { Decoration, EditorView, lineNumbers, type DecorationSet } from '@codemirror/view';
  import { get } from 'svelte/store';
  import { untrack } from 'svelte';
  import { t } from '../lib/i18n';
  import { langFor } from '../lib/editor/languages';
  import { normalizeEditorTheme, themeExtension } from '../lib/editor/themes';
  import { openFiles } from '../lib/fs/editor';
  import { getWorkspace } from '../lib/fs/store';
  import { ui } from '../lib/stores/app';

  let { path, line }: { path: string; line: number } = $props();

  const MAX_PREVIEW_BYTES = 1_048_576;
  const hitLine = Decoration.line({ class: 'cm-search-hit-line' });

  let host = $state<HTMLDivElement | null>(null);
  let text = $state<string | null>(null);
  let note = $state<string | null>(null);

  function highlightHit(lineNo: number) {
    return StateField.define<DecorationSet>({
      create(state) {
        if (lineNo < 1 || lineNo > state.doc.lines) return Decoration.none;
        return Decoration.set([hitLine.range(state.doc.line(lineNo).from)]);
      },
      update(deco) {
        return deco;
      },
      provide: (field) => EditorView.decorations.from(field),
    });
  }

  function keepWheel(e: WheelEvent) {
    e.stopPropagation();
  }

  function keepClick(e: MouseEvent) {
    e.stopPropagation();
  }

  $effect(() => {
    const filePath = path;
    let cancelled = false;
    untrack(() => {
      text = null;
      note = null;
    });

    void (async () => {
      const open = get(openFiles).find((file) => file.path === filePath);
      if (open) {
        if (cancelled) return;
        if (open.content.length > MAX_PREVIEW_BYTES) {
          note = $t('editor.search.hitTooBig');
          return;
        }
        text = open.content;
        return;
      }

      const fs = getWorkspace();
      if (!fs) {
        if (!cancelled) note = $t('editor.search.hitUnreadable');
        return;
      }

      try {
        if (fs.fileStat) {
          const stat = await fs.fileStat(filePath);
          if (stat.size > MAX_PREVIEW_BYTES) {
            if (!cancelled) note = $t('editor.search.hitTooBig');
            return;
          }
        } else if (fs.fileSize) {
          const size = await fs.fileSize(filePath);
          if (size > MAX_PREVIEW_BYTES) {
            if (!cancelled) note = $t('editor.search.hitTooBig');
            return;
          }
        }
        const body = await fs.readFile(filePath);
        if (cancelled) return;
        if (body.length > MAX_PREVIEW_BYTES) {
          note = $t('editor.search.hitTooBig');
          return;
        }
        text = body;
      } catch {
        if (!cancelled) note = $t('editor.search.hitUnreadable');
      }
    })();

    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    const parent = host;
    const body = text;
    const themeId = normalizeEditorTheme($ui.editorTheme);
    const filePath = path;
    const lineNo = line;
    if (!parent || body == null) return;

    const editor = new EditorView({
      parent,
      state: EditorState.create({
        doc: body,
        extensions: [
          lineNumbers(),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({ tabindex: '-1' }),
          themeExtension(themeId),
          langFor(filePath),
          highlightHit(lineNo),
          EditorView.theme({
            '&': { height: '100%' },
            '.cm-scroller': { overflow: 'auto', overscrollBehavior: 'contain' },
            '&.cm-focused': { outline: 'none' },
            '.cm-line.cm-search-hit-line': {
              backgroundColor: 'var(--accent-muted, rgba(127, 127, 127, 0.28))',
            },
          }),
        ],
      }),
    });

    const safeLine = Math.min(Math.max(1, lineNo), editor.state.doc.lines);
    const pos = editor.state.doc.line(safeLine).from;
    const frame = requestAnimationFrame(() => {
      editor.dispatch({
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
    });

    return () => {
      cancelAnimationFrame(frame);
      editor.destroy();
    };
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="preview" onwheel={keepWheel} onclick={keepClick}>
  {#if note}
    <p class="note">{note}</p>
  {:else if text != null}
    <div class="host" bind:this={host}></div>
  {:else}
    <p class="note">{$t('editor.folder.loading')}</p>
  {/if}
</div>

<style>
  .preview {
    width: 100%;
    margin-top: 0.35rem;
    overflow: hidden;
    overscroll-behavior: contain;
    border: 1px solid var(--border);
    border-radius: 6px;
  }

  .host {
    width: 100%;
    height: min(420px, 55vh);
  }

  .note {
    margin: 0;
    padding: 0.75rem;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }
</style>
