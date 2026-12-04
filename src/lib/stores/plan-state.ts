import { writable } from 'svelte/store';
import type { PersistedPlan } from '../types';

/** Visible plan. Chat sessions mirror the active session into this store. */
export const planState = writable<PersistedPlan | null>(null);
