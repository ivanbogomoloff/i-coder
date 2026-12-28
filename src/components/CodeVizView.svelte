<script lang="ts">
  import { t } from '../lib/i18n';
  import { openFiles } from '../lib/fs/editor';
  import { vizSelTabRange, vizTabPath } from '../lib/fs/preview-tab';
  import { openFileAtLine } from '../lib/editor/reveal';
  import { ui } from '../lib/stores/app';
  import { isLightEditorTheme, normalizeEditorTheme } from '../lib/editor/themes';
  import { renderMermaidIn } from '../lib/plan/mermaid';
  import { buildCfg, supportsTreeSitter } from '../lib/treesitter/service';
  import MermaidZoomOverlay from './MermaidZoomOverlay.svelte';

  let {
    tab,
    onOpenFile,
  }: {
    tab: string;
    onOpenFile: (path: string) => void;
  } = $props();

  const sourcePath = $derived(vizTabPath(tab) ?? vizSelTabRange(tab)?.path ?? null);
  const selection = $derived(vizSelTabRange(tab));
  const file = $derived(sourcePath ? ($openFiles.find((item) => item.path === sourcePath) ?? null) : null);
  const lightTheme = $derived(isLightEditorTheme(normalizeEditorTheme($ui.editorTheme)));

  let host: HTMLDivElement | undefined = $state();
  let status = $state($t('editor.viz.loading'));
  let truncated = $state(false);
  let lineByNode = $state<Record<string, number>>({});
  let ticket = 0;

  $effect(() => {
    const path = sourcePath;
    const content = file?.content ?? '';
    const range = selection ? { from: selection.from, to: selection.to } : null;
    const root = host;
    if (!path || !root) return;
    if (!supportsTreeSitter(path)) {
      status = $t('editor.viz.unsupported');
      root.replaceChildren();
      return;
    }
    const n = ++ticket;
    status = $t('editor.viz.loading');
    truncated = false;
    void buildCfg(path, content, range)
      .then((result) => {
        if (n !== ticket || !host) return;
        if (!result || !result.source.trim()) {
          status = $t('editor.viz.empty');
          host.replaceChildren();
          return;
        }
        lineByNode = result.lines;
        truncated = result.truncated;
        const pre = document.createElement('pre');
        pre.className = 'mermaid';
        pre.textContent = result.source;
        host.replaceChildren(pre);
        status = '';
        const handle = renderMermaidIn(host, !lightTheme, 'elk');
        void handle.done.then(() => {
          if (n !== ticket || !host) return;
          bindNodeClicks(host);
        });
      })
      .catch(() => {
        if (n !== ticket) return;
        status = $t('editor.viz.failed');
        host?.replaceChildren();
      });
  });

  function nodeKey(raw: string): string | null {
    const match = raw.match(/(g\d+_n\d+)/);
    return match?.[1] ?? null;
  }

  function bindNodeClicks(root: HTMLElement) {
    for (const node of root.querySelectorAll<SVGGElement>('g.node')) {
      const key = nodeKey(node.id) ?? nodeKey(node.getAttribute('data-id') ?? '');
      if (!key || lineByNode[key] == null) continue;
      node.style.cursor = 'pointer';
      node.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        const line = lineByNode[key];
        if (!sourcePath || !line) return;
        openFileAtLine(sourcePath, onOpenFile, line);
      };
    }
  }
</script>

<div class="code-viz">
  {#if status}
    <div class="status">{status}</div>
  {/if}
  {#if truncated}
    <div class="note">{$t('editor.viz.truncated')}</div>
  {/if}
  <div class="diagram" bind:this={host}></div>
  <MermaidZoomOverlay root={host} />
</div>

<style>
  .code-viz {
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    overflow: auto;
  }

  .status,
  .note {
    flex: 0 0 auto;
    padding: 0.5rem 0.75rem;
    color: var(--muted, #888);
    font-size: 0.85rem;
  }

  .diagram {
    flex: 1 1 auto;
    min-height: 0;
    padding: 0.75rem;
  }

  .diagram :global(pre.mermaid) {
    margin: 0;
    background: transparent;
  }

  .diagram :global(svg) {
    max-width: 100%;
    height: auto;
  }
</style>
