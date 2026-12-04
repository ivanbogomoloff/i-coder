<script lang="ts">
  import { productChrome, type ReportIssueItemProps } from '../lib/product/features';

  let { onReport }: ReportIssueItemProps = $props();
</script>

{#if $productChrome}
  {@const Item = $productChrome.ReportIssueItem}
  <Item {onReport} />
{/if}
