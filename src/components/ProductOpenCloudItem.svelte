<script lang="ts">
  import { productChrome, type OpenCloudItemProps } from '../lib/product/features';

  let { onOpen, variant = 'menu' }: OpenCloudItemProps = $props();
</script>

{#if $productChrome}
  {@const Item = $productChrome.OpenCloudItem}
  <Item {onOpen} {variant} />
{/if}
