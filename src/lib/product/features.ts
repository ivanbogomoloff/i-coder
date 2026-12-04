import { get, writable } from 'svelte/store';
import type { Component } from 'svelte';
import type { WorkspaceMode } from '../cloud/types';
import type { AppLocale } from '../i18n/types';

export const PRODUCT_FEATURE_IDS = [
  'profile',
  'payments',
  'icoderModels',
  'siteChrome',
  'download',
] as const;

export type ProductFeatureId = (typeof PRODUCT_FEATURE_IDS)[number];

export type SiteFooterProps = {
  buildMeta?: string;
  showDisclaimer?: boolean;
  showPaymentRefund?: boolean;
  class?: string;
};

export type SupportChannelsProps = {
  ariaLabel?: string;
  compact?: boolean;
};

/** Paywall CTA has no host props; the product pack owns the markup. */
export type PaywallActionsProps = Record<string, never>;

export type LoginButtonProps = {
  onLogin: () => void;
  variant?: 'toolbar' | 'welcome';
};

export type OpenCloudItemProps = {
  onOpen: () => void;
  variant?: 'menu' | 'welcome';
};

export type CloudMenuProps = {
  workspaceMode: WorkspaceMode;
  cloudProjectId?: string | null;
  savingCloud?: boolean;
  onImportCloud: () => void;
  onSyncCloud: () => void;
  onReloadCloud: () => void;
  onShare: () => void;
};

export type ReportIssueItemProps = {
  onReport: () => void;
};

export type ProductChrome = {
  SiteFooter: Component<SiteFooterProps>;
  SupportChannels: Component<SupportChannelsProps>;
  PaywallActions: Component<PaywallActionsProps>;
  LoginButton: Component<LoginButtonProps>;
  OpenCloudItem: Component<OpenCloudItemProps>;
  CloudMenu: Component<CloudMenuProps>;
  ReportIssueItem: Component<ReportIssueItemProps>;
};

type FeatureMap = Record<ProductFeatureId, boolean>;

const featureState = writable<FeatureMap>({
  profile: false,
  payments: false,
  icoderModels: false,
  siteChrome: false,
  download: false,
});
const chromeState = writable<ProductChrome | null>(null);

/** Build default until `registerProduct({ defaultLocale })`. OSS stays English. */
let registeredDefaultLocale: AppLocale | null = null;

/** Reactive flags. Off until `registerProduct` runs (product pack or test setup). */
export const productFeatures = featureState;

/** Footer, login, cloud menu, and report item registered by the product pack. */
export const productChrome = chromeState;

export function enabled(id: ProductFeatureId): boolean {
  return get(featureState)[id];
}

/** English unless the product pack registered another supported locale. */
export function getDefaultLocale(): AppLocale {
  return registeredDefaultLocale ?? 'en';
}

/** Test helper. Does not change feature flags. */
export function resetDefaultLocale(): void {
  registeredDefaultLocale = null;
}

export function registerProduct(opts: {
  features: readonly ProductFeatureId[];
  chrome?: ProductChrome;
  defaultLocale?: AppLocale;
}): void {
  featureState.update((current) => {
    const next = { ...current };
    for (const id of opts.features) next[id] = true;
    return next;
  });
  if (opts.chrome) chromeState.set(opts.chrome);
  if (opts.defaultLocale === 'en' || opts.defaultLocale === 'ru') {
    registeredDefaultLocale = opts.defaultLocale;
  }
}
