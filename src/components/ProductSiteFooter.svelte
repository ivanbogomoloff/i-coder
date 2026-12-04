<script lang="ts">
  import { productChrome, productFeatures, type SiteFooterProps } from '../lib/product/features';

  let {
    buildMeta = '',
    showDisclaimer = false,
    showPaymentRefund = true,
    class: className = '',
  }: SiteFooterProps = $props();
</script>

{#if $productFeatures.siteChrome && $productChrome}
  {@const Footer = $productChrome.SiteFooter}
  <Footer {buildMeta} {showDisclaimer} {showPaymentRefund} class={className} />
{/if}
