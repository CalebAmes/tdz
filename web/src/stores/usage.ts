// How much of its limits each account has used, as the server last said ("Usage" in shared/api.ts). It comes over the
// events socket (stores/sessions.tsx) and is kept outside of React's tree, so a new reading redraws only what shows it.
import { useSyncExternalStore } from 'react';
import type { Usage } from '../../../shared/api.ts';

let current: Usage | null = null;
const listeners = new Set<() => void>();

export function receiveUsage(usage: Usage): void {
  if (!Array.isArray(usage?.accounts)) return;
  current = usage;
  listeners.forEach((notify) => notify());
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** Null until the server has said it. */
export function useUsage(): Usage | null {
  return useSyncExternalStore(subscribe, () => current);
}
