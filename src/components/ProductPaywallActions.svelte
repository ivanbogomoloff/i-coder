<script lang="ts">
  import { productChrome, productFeatures } from '../lib/product/features';
</script>

{#if $productFeatures.payments && $productChrome}
  {@const Actions = $productChrome.PaywallActions}
  <Actions />
{/if}
