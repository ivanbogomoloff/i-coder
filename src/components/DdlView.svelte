<script lang="ts">
  import { MariaSQL, PostgreSQL, sql } from '@codemirror/lang-sql';
  import { bracketMatching } from '@codemirror/language';
  import { EditorState } from '@codemirror/state';
  import { drawSelection, EditorView, lineNumbers } from '@codemirror/view';
  import { ddlDocs } from '../lib/db/ddl-doc';
  import type { DbEngine } from '../lib/db/types';
  import { normalizeEditorTheme, themeExtension } from '../lib/editor/themes';
  import { ui } from '../lib/stores/app';
  import { t } from '../lib/i18n';

  let { tabId }: { tabId: string } = $props();

  const doc = $derived($ddlDocs[tabId] ?? null);
  let host = $state<HTMLDivElement | null>(null);

  function language(engine: DbEngine) {
    return sql({
      dialect: engine === 'mariadb' ? MariaSQL : PostgreSQL,
      upperCaseKeywords: true,
    });
  }

  $effect(() => {
    const parent = host;
    const current = doc;
    if (!parent || !current) return;
    const themeId = normalizeEditorTheme($ui.editorTheme);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: current.sql,
        extensions: [
          lineNumbers(),
          drawSelection(),
          bracketMatching(),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          language(current.engine),
          themeExtension(themeId),
          EditorView.theme({
            '&': { height: '100%' },
            '.cm-scroller': { overflow: 'auto' },
          }),
        ],
      }),
    });
    return () => view.destroy();
  });
</script>

<div class="ddl">
  {#if doc}
    <div class="host" bind:this={host}></div>
  {:else}
    <p class="hint">{$t('modules.db.ddlUnavailable')}</p>
  {/if}
</div>

<style>
  .ddl,
  .host {
    height: 100%;
    min-height: 0;
  }

  .hint {
    margin: 0.8rem;
    color: var(--fg-muted);
  }
</style>
