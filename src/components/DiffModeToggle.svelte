<script lang="ts">
  import { Columns2 } from 'lucide-svelte';
  import { t } from '../lib/i18n';
  import type { DiffViewMode } from '../lib/types';

  let {
    mode,
    onChange,
  }: {
    mode: DiffViewMode;
    onChange: (mode: DiffViewMode) => void;
  } = $props();

  // Тоггл: зажат = side-by-side, отжат = встроенный (inline, по умолчанию).
  const sideBySide = $derived(mode === 'side-by-side');
  const title = $derived(
    sideBySide ? $t('editor.diff.inline') : $t('editor.diff.sideBySide'),
  );

  function toggle() {
    onChange(sideBySide ? 'inline' : 'side-by-side');
  }
</script>

<button
  type="button"
  class="btn btn-ghost btn-sm icon toggle"
  class:active={sideBySide}
  aria-pressed={sideBySide}
  aria-label={$t('editor.diff.sideBySideShort')}
  {title}
  onclick={toggle}
>
  <Columns2 size={14} />
</button>

<style>
  .toggle.active {
    background: var(--accent-muted);
    color: var(--fg);
  }
</style>
