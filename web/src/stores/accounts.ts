// The accounts of the CLIs, as the server last said ("Accounts" in shared/api.ts). Like the usage they come over the events
// socket (stores/sessions.tsx) and are kept outside of React's tree.
import { useSyncExternalStore } from 'react';
import type { Account } from '../../../shared/api.ts';
import { markedAccount } from '../lib/accounts.ts';

let current: Account[] = [];
let adding = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((notify) => notify());

export function receiveAccounts(accounts: Account[]): void {
  if (!Array.isArray(accounts)) return;
  current = accounts;
  tell();
}

/** Opens or closes the "Add account" dialog. It is asked for from a panel, a sheet and a page, and outlives the first two. */
export function showAddAccount(open: boolean): void {
  adding = open;
  tell();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** Empty until the server has said it. */
export const useAccounts = (): Account[] => useSyncExternalStore(subscribe, () => current);
export const useAddAccountOpen = (): boolean => useSyncExternalStore(subscribe, () => adding);
/** The account to name on something that runs in `id`; null while there is nothing to tell apart. */
export const useMarkedAccount = (id: string | null | undefined): Account | null => markedAccount(useAccounts(), id);
