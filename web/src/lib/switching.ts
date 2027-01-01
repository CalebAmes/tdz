// Moving a running Claude session to another account, in words ("Switching" in shared/api.ts).
import type { Account, Session, SwitchCheck } from '../../../shared/api.ts';
import { accountsOf } from './accounts.ts';

const isLive = (session: Session) => session.status === 'running' || session.status === 'starting';

/**
 * Is "Switch account" offered on this session? "attached": it is a window onto a tmux session that TDZ did not start, so it
 * is only said why not. Null: there is nothing to switch, or nowhere to switch to.
 */
export function switchOffer(session: Session, accounts: readonly Account[]): 'yes' | 'attached' | null {
  if (!isLive(session) || session.signIn || accountsOf(accounts, 'claude').length < 2) return null;
  if (session.tmux?.role === 'attach') return 'attached';
  return accounts.find((account) => account.id === session.account)?.cli === 'claude' ? 'yes' : null;
}
export const ATTACHED_WORDS = "Can't switch: not started in TDZ";

/** What the server says stands in the way, in a few words and without the full stop; a sentence not known here stays as it is. */
const SHORT: readonly (readonly [RegExp, string])[] = [
  [/^Send it one message first\b/, 'Send it one message first'],
  [/^TDZ did not start this one\b/, 'Not started in TDZ'],
  [/^Only Claude Code sessions\b/, 'Claude Code only'],
  [/^It is not running\b/, 'Not running'],
  [/^Its folder is gone\b/, 'Folder is gone'],
  [/^It was started without TDZ's hooks\b/, "Started without TDZ's hooks"],
  [/^TDZ cannot open (this one|it) again by itself\b/, "TDZ can't reopen its command"],
  [/ keeps its conversations to itself\.$/, "Doesn't share conversations"],
  [/^It does not have this conversation\b/, "Doesn't have this conversation"],
];
export const shortProblem = (sentence: string): string => SHORT.find(([pattern]) => pattern.test(sentence))?.[1] ?? sentence.replace(/\.$/, '');

/** What a switch ends, in a line. Claude names what it has running when a turn ends; that it named nothing is no proof that there is nothing. */
export function switchLine({ fresh, background }: Pick<SwitchCheck, 'fresh' | 'background'>): string {
  if (fresh) return 'Claude restarts. Unsent text is lost.';
  if (background?.length) return `Claude restarts with this conversation. This stops: ${background.join(', ')}. Unsent text is lost.`;
  return 'Claude restarts with this conversation. Background tasks and unsent text are lost.';
}
