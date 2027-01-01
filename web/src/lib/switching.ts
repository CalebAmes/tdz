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
export const ATTACHED_WORDS = 'Switch account: only for sessions started in TDZ';

/** What the background line says. Claude names what it has running when a turn ends; that it named nothing is no proof that there is nothing. */
export function backgroundWords(background: SwitchCheck['background']): string {
  const stops = 'Background commands and subagents stop';
  if (background === null) return stops + '. TDZ cannot tell whether there are any.';
  if (background.length === 0) return stops + '. Claude named none when its last turn ended, but there may be some by now.';
  return stops + '. Running when its last turn ended: ' + background.join(', ') + '.';
}

/** What happens, a line each. `to`: the account's name. */
export function switchLines(check: SwitchCheck, to: string): string[] {
  const unsent = 'Text typed in the terminal and not sent is lost.';
  if (check.fresh) return [`Nothing has been said in it yet, so Claude closes and starts afresh on ${to}.`, unsent];
  return [
    `Claude closes and opens again with the same conversation on ${to}. The whole conversation goes to that account.`,
    backgroundWords(check.background),
    'What you allowed for this session is asked again.',
    unsent,
    'The first message there may cost more, because Claude reads the whole conversation again.',
    'If Claude then asks about the account, choose to continue in a copy.',
  ];
}
