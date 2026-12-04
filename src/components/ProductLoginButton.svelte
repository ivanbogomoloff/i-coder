<script lang="ts">
  import { productChrome, productFeatures, type LoginButtonProps } from '../lib/product/features';

  let { onLogin, variant = 'toolbar' }: LoginButtonProps = $props();
</script>

{#if $productFeatures.profile && $productChrome}
  {@const Button = $productChrome.LoginButton}
  <Button {onLogin} {variant} />
{/if}
