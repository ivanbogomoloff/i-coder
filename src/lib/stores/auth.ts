import { writable, derived, get } from 'svelte/store';
import { acceptOffer, deleteAccount, fetchMe, logout, type AuthPlan, type AuthUser, type AuthUsage } from '../auth/api';
import {
  ANONYMOUS_OWNER,
  LOCAL_OWNER_KEY,
  clearBrowserStorage,
  ownerSyncAction,
  readLocalOwner,
  writeLocalOwner,
} from '../browser/user-data';
import { enabled } from '../product/features';
import { isDesktop } from '../platform/detect';
import { storageGet, storageRemove, storageSet } from '../platform/local-store';
import {
  fetchOfferVersion,
  takePendingOfferAccept,
} from '../terms/offer';

export type AuthStatus = 'loading' | 'anonymous' | 'authenticated';

export type AuthState = {
  status: AuthStatus;
  user: AuthUser | null;
  usage: AuthUsage | null;
  plan: AuthPlan | null;
};

const HAD_SESSION_KEY = 'ai-context:had-session';

const initial: AuthState = {
  status: 'loading',
  user: null,
  usage: null,
  plan: null,
};

export const authState = writable<AuthState>(initial);

export const isAuthenticated = derived(authState, ($a) => $a.status === 'authenticated');

export function hasHadSession(): boolean {
  return storageGet(HAD_SESSION_KEY) === '1';
}

/** Optimistic hint before OAuth redirect so home can refreshAuth on return. */
export function markHadSession(): void {
  setHadSession(true);
}

function setHadSession(value: boolean) {
  try {
    if (value) storageSet(HAD_SESSION_KEY, '1');
    else storageRemove(HAD_SESSION_KEY);
  } catch {
    /* ignore quota / private mode */
  }
}

/**
 * Same owner reloads keep local data. Session expiry also keeps it.
 * A different signed-in user wipes the shared profile.
 */
export async function syncBrowserOwner(userId: string | null): Promise<void> {
  const prev = readLocalOwner();
  const action = ownerSyncAction(prev, userId);
  if (action === 'wipe') await wipeBrowserUserData();
  // Keep the last signed-in owner when the session ends, so the next login
  // can tell the same person from a different account.
  if (userId == null && prev && prev !== ANONYMOUS_OWNER) return;
  writeLocalOwner(userId);
}

async function wipeBrowserUserData(): Promise<void> {
  const { setPersistSuspended } = await import('./persist');
  setPersistSuspended(true);
  try {
    try {
      const { discardOpenWorkspace } = await import('../fs/store');
      await discardOpenWorkspace();
    } catch (e) {
      console.error('Failed to drop open workspace before storage wipe', e);
    }
    try {
      const { resetSessionStores } = await import('./app');
      resetSessionStores();
    } catch (e) {
      console.error('Failed to reset session stores before storage wipe', e);
    }
    await clearBrowserStorage();
  } finally {
    setPersistSuspended(false);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === null || ev.key === LOCAL_OWNER_KEY) {
      window.location.reload();
    }
  });
}

/** Product accounts exist only when the client-product pack registered `profile`. */
function skipWithoutProductAuth(): boolean {
  if (enabled('profile')) return false;
  authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
  return true;
}

export async function refreshAuth(): Promise<void> {
  if (skipWithoutProductAuth()) return;
  authState.update((s) => ({ ...s, status: s.user ? 'authenticated' : 'loading' }));
  try {
    const me = await fetchMe();
    if (!me) {
      await syncBrowserOwner(null);
      authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
      return;
    }
    const pending = takePendingOfferAccept();
    await syncBrowserOwner(me.user.id);
    setHadSession(true);
    let user = me.user;
    if (pending && pending !== user.acceptedOfferVersion) {
      try {
        const accepted = await acceptOffer(pending);
        user = {
          ...user,
          acceptedOfferVersion: accepted.acceptedOfferVersion,
          llmTransferAccepted: accepted.llmTransferAccepted,
        };
      } catch {
        /* modal will prompt for explicit accept */
      }
    }
    authState.set({
      status: 'authenticated',
      user,
      usage: me.usage,
      plan: me.plan,
    });
  } catch {
    // Keep prior session UI if refresh fails transiently; otherwise anonymous.
    if (!get(authState).user) {
      authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
    } else {
      authState.update((s) => ({ ...s, status: 'authenticated' }));
    }
  }
}

export async function acceptCurrentOffer(): Promise<void> {
  const version = await fetchOfferVersion();
  const accepted = await acceptOffer(version);
  authState.update((s) => {
    if (!s.user) return s;
    return {
      ...s,
      user: {
        ...s.user,
        acceptedOfferVersion: accepted.acceptedOfferVersion,
        llmTransferAccepted: accepted.llmTransferAccepted,
      },
    };
  });
}

/** Home page: restore the session. Desktop always asks the cookie jar. */
export async function refreshAuthIfHadSession(): Promise<void> {
  if (skipWithoutProductAuth()) return;
  if (isDesktop()) {
    await refreshAuth();
    return;
  }
  if (!hasHadSession()) {
    authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
    if (readLocalOwner() !== ANONYMOUS_OWNER) await syncBrowserOwner(null);
    return;
  }
  await refreshAuth();
}

export async function signOut(): Promise<void> {
  try {
    await logout();
  } catch {
    /* still clear local state */
  }
  await wipeBrowserUserData();
  writeLocalOwner(null);
  authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
}

/** Delete account on the server, then clear local auth state (cookie already cleared by API). */
export async function deleteMyAccount(confirmName: string): Promise<void> {
  await deleteAccount(confirmName);
  await wipeBrowserUserData();
  writeLocalOwner(null);
  authState.set({ status: 'anonymous', user: null, usage: null, plan: null });
}

/** Apply remaining token balance from an i-coder chat SSE finish chunk. */
export function applyStreamBalance(patch: { balanceLite?: number; balancePro?: number }): void {
  const hasLite = typeof patch.balanceLite === 'number' && Number.isFinite(patch.balanceLite);
  const hasPro = typeof patch.balancePro === 'number' && Number.isFinite(patch.balancePro);
  if (!hasLite && !hasPro) return;
  authState.update((s) => {
    if (!s.usage) {
      const balanceLite = hasLite ? Math.max(0, patch.balanceLite!) : 0;
      const balancePro = hasPro ? Math.max(0, patch.balancePro!) : 0;
      return {
        ...s,
        usage: {
          balance: balanceLite + balancePro,
          balanceLite,
          balancePro,
          rpm: 0,
          burst: 0,
          maxCompletionTokens: 0,
          upstream: '',
        },
      };
    }
    const balanceLite = hasLite ? Math.max(0, patch.balanceLite!) : s.usage.balanceLite;
    const balancePro = hasPro ? Math.max(0, patch.balancePro!) : s.usage.balancePro;
    return {
      ...s,
      usage: {
        ...s.usage,
        balanceLite,
        balancePro,
        balance: balanceLite + balancePro,
      },
    };
  });
}
