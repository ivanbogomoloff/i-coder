import { preprocessMeltUI, sequence } from '@melt-ui/pp'

/** @type {import("@sveltejs/vite-plugin-svelte").SvelteConfig} */
export default {
  preprocess: sequence([preprocessMeltUI()]),
}
