<script lang="ts">
  import { productChrome, productFeatures, type SupportChannelsProps } from '../lib/product/features';
  import { t } from '../lib/i18n';

  let { ariaLabel, compact = false }: SupportChannelsProps = $props();
  const label = $derived(ariaLabel ?? $t('shell.support.channels'));
</script>

{#if $productFeatures.siteChrome && $productChrome}
  {@const Channels = $productChrome.SupportChannels}
  <Channels ariaLabel={label} {compact} />
{/if}
