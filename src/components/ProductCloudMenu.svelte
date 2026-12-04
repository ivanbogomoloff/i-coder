<script lang="ts">
  import { productChrome, type CloudMenuProps } from '../lib/product/features';

  let {
    workspaceMode,
    cloudProjectId = null,
    savingCloud = false,
    onImportCloud,
    onSyncCloud,
    onReloadCloud,
    onShare,
  }: CloudMenuProps = $props();
</script>

{#if $productChrome}
  {@const Menu = $productChrome.CloudMenu}
  <Menu {workspaceMode} {cloudProjectId} {savingCloud} {onImportCloud} {onSyncCloud} {onReloadCloud} {onShare} />
{/if}
