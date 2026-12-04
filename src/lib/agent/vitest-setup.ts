import { PRODUCT_FEATURE_IDS, registerProduct } from '../product/features';

if (process.env.VITE_PRODUCT_I_CODER_RU === '1') {
  registerProduct({ features: PRODUCT_FEATURE_IDS, defaultLocale: 'ru' });
}

const store = new Map<string, string>();

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  },
  configurable: true,
});
