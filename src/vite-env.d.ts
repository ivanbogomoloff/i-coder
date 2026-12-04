/// <reference types="svelte" />
/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_VERSION?: string;
  readonly VITE_BUILD_DATE?: string;
  readonly VITE_GIT_COMMIT?: string;
  readonly VITE_API_BASE?: string;
  readonly VITE_DESKTOP?: string;
  /** `1` when the i-coder.ru product pack is bundled. */
  readonly VITE_PRODUCT_I_CODER_RU?: string;
}

/** Side-effect entry. Vite aliases it to client-product when the product build is on. */
declare module '@icoder/product-entry' {}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
