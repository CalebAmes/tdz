// The accounts of the CLIs, as the app talks about them ("Accounts" in shared/api.ts).
import type { CSSProperties } from 'react';
import type { Account, Session, UsageAccount, UsageCli, UsageReading } from '../../../shared/api.ts';

/** Points --agent at the account's own color, for the element and its subtree; nothing for one that has the CLI's. */
export const colorStyle = (color: string | null): CSSProperties | undefined => (color === null ? undefined : ({ '--agent': color } as CSSProperties));

export const accountsOf = (accounts: readonly Account[], cli: UsageCli | null): Account[] => accounts.filter((account) => account.cli === cli);

/** The account to name on something that runs in `id`; null while its CLI has only one, for then there is nothing to tell apart. */
export function markedAccount(accounts: readonly Account[], id: string | null | undefined): Account | null {
  const account = accounts.find((a) => a.id === id);
  return account && accountsOf(accounts, account.cli).length > 1 ? account : null;
}

const isLive = (session: Session) => session.status === 'running' || session.status === 'starting';
/** The session in which somebody is signing in to this account now. */
export const signInOf = (sessions: readonly Session[], id: string): Session | null => sessions.find((s) => s.signIn && s.account === id && isLive(s)) ?? null;
/** How many sessions run in it, not counting its sign-in. */
export const liveIn = (sessions: readonly Session[], id: string): number => sessions.filter((s) => s.account === id && !s.signIn && isLive(s)).length;

/**
 * The account chosen for a start until the person says otherwise. `kept`: what the agent and the profile keep, in that
 * order. `last`: the one used last on this device, for a start that nothing is kept for.
 */
export function presetAccount(choices: readonly Account[], kept: readonly (string | null | undefined)[], last: string | null): Account | null {
  const find = (id: string | null | undefined) => choices.find((account) => account.id === id);
  return kept.map(find).find((account) => account !== undefined) ?? find(last) ?? choices[0] ?? null;
}

/** What a shared account shares, in words, from the names in the first account's folder. */
const SHARED_WORDS: Record<string, string> = { 'settings.json': 'settings', projects: 'conversations', 'file-history': 'file history', 'CLAUDE.md': 'instructions' };
export function sharedWords(names: readonly string[]): string {
  const words = names.map((name) => SHARED_WORDS[name] ?? name);
  return words.length > 1 ? words.slice(0, -1).join(', ') + ' and ' + words.at(-1) : (words[0] ?? '');
}

/** Two readings of one login differ by what was used in between; the times at which the limits reset are the login's own. */
const SAME_MS = 2 * 60_000;
/** Are these, by the look of their limits, the same login? Then somebody signed in to the account they had already. */
export function looksLikeSameLogin(a: UsageReading, b: UsageReading): boolean {
  const resets = (reading: UsageReading) => reading.limits.filter((limit) => limit.resetsAt !== null && (limit.percent ?? 0) > 0);
  const [left, right] = [resets(a), resets(b)];
  return left.length > 0 && left.length === right.length && left.every((limit, i) => {
    const other = right[i]!;
    return limit.name === other.name && Math.abs(Date.parse(limit.resetsAt!) - Date.parse(other.resetsAt!)) < SAME_MS && Math.abs(limit.percent! - (other.percent ?? 0)) <= 2;
  });
}

export type SignInState = 'signing-in' | 'reading' | 'ready' | 'signed-out' | 'unknown';
/** How a sign-in went. `usage`: the account in the usage display; absent when its CLI is not shown there, and then the command's own word counts. */
export function signInState(session: Pick<Session, 'status' | 'exitCode'>, usage: UsageAccount | undefined): SignInState {
  if (session.status === 'running' || session.status === 'starting') return 'signing-in';
  if (!usage) return session.exitCode === 0 ? 'ready' : 'signed-out';
  if (usage.checking) return 'reading';
  if (usage.reading || usage.problem?.kind === 'no-limits') return 'ready';
  return usage.problem?.kind === 'signed-out' ? 'signed-out' : 'unknown';
}
