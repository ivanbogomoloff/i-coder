<script lang="ts">
  import { EditorState } from '@codemirror/state';
  import { drawSelection, EditorView } from '@codemirror/view';
  import { ui } from '../lib/stores/app';
  import { langFor, langForFence } from '../lib/editor/languages';
  import { normalizeEditorTheme, themeExtension } from '../lib/editor/themes';

  let {
    code,
    language = 'txt',
    path = '',
    expanded = false,
  }: {
    code: string;
    language?: string;
    path?: string;
    expanded?: boolean;
  } = $props();

  let host = $state<HTMLDivElement | null>(null);
  const themeId = $derived(normalizeEditorTheme($ui.editorTheme));

  $effect(() => {
    const parent = host;
    const text = code;
    const lang = language;
    const filePath = path;
    const theme = themeId;
    const open = expanded;
    if (!parent) return;
    const chrome = EditorView.theme({
      '&': {
        height: 'auto',
        maxHeight: open ? 'min(70vh, 520px)' : '114px',
        fontSize: '12.5px',
        '--editor-font-size': '12.5px',
        '--editor-line-height': '19px',
        background: 'transparent',
      },
      '.cm-scroller': {
        overflowX: 'hidden',
        overflowY: open ? 'auto' : 'hidden',
        maxHeight: open ? 'min(70vh, 520px)' : '114px',
      },
      '.cm-content': {
        fontFamily: 'var(--font-mono)',
        padding: '0.35rem 0.55rem',
      },
      '.cm-gutters': {
        display: 'none',
      },
      '&.cm-focused': {
        outline: 'none',
      },
    });
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: text,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ tabindex: '0' }),
          drawSelection(),
          themeExtension(theme),
          chrome,
          filePath ? langFor(filePath) : langForFence(lang),
        ],
      }),
    });
    return () => view.destroy();
  });
</script>

<div class="chat-activity-cm" class:expanded bind:this={host}></div>

<style>
  .chat-activity-cm {
    min-width: 0;
  }

  .chat-activity-cm :global(.cm-editor) {
    background: transparent;
  }
</style>
