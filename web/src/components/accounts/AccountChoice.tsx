// Which account a start runs in, asked only when the CLI it runs has more than one.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Account, AgentKind } from '../../../../shared/api.ts';
import { accountCliOf } from '../../../../shared/command.ts';
import { useNow } from '../../hooks/useNow.ts';
import { accountsOf, colorStyle, presetAccount } from '../../lib/accounts.ts';
import { summaryOf } from '../../lib/usage.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useUsage } from '../../stores/usage.ts';
import '../AgentTag.css'; // the agent-* colors
import { USAGE_TICK_MS } from '../usage/UsageDetails.tsx';
import { UsageBar } from '../usage/UsageFigure.tsx';
import '../usage/Usage.css';
import './Accounts.css';

const lastKey = (cli: string) => 'tdz.new.account.' + cli;
function lastUsed(cli: string): string | null {
  try {
    return localStorage.getItem(lastKey(cli));
  } catch {
    return null; // storage can be blocked
  }
}

export type AccountChoice = {
  /** What to send along with the start; undefined when there is nothing to choose. */
  account: string | undefined;
  /** The person picked it here, rather than leaving what was set. */
  picked: boolean;
  /** The tiles; null when there is nothing to choose. */
  fields: ReactNode;
  /** Call when a start went ahead: the next one on this device begins with the same account. */
  remember: () => void;
};

/**
 * `command` and `kind`: what is to run; null while not known. `kept`: the accounts the agent and the profile keep.
 * `asked`: the one the dialog was opened for. `own`: a start of the person's own, which goes by the last one; an agent's goes by what it keeps, as its one-tap start does.
 */
export function useAccountChoice(command: string | null, kind: AgentKind, kept: readonly (string | null | undefined)[], { asked, own }: { asked?: string; own: boolean }): AccountChoice {
  const cli = command === null ? null : accountCliOf(command, kind);
  const choices = accountsOf(useAccounts(), cli);
  const [picked, setPicked] = useState<string | null>(asked ?? null);
  // another profile that keeps an account of its own: that one is shown, not a pick from before
  const keptKey = kept.find((id) => choices.some((account) => account.id === id)) ?? null;
  useEffect(() => {
    if (keptKey !== null && asked === undefined) setPicked(null);
  }, [keptKey, asked]);

  const pickedHere = choices.find((account) => account.id === picked) ?? null;
  const chosen = pickedHere ?? presetAccount(choices, kept, own && cli !== null ? lastUsed(cli) : null);
  const offered = choices.length > 1 && chosen !== null;
  return {
    account: offered ? chosen.id : undefined,
    picked: offered && pickedHere !== null,
    fields: offered ? <AccountTiles choices={choices} chosen={chosen.id} onChoose={setPicked} /> : null,
    remember() {
      if (!offered || !own) return;
      try {
        localStorage.setItem(lastKey(chosen.cli), chosen.id);
      } catch {
        // not remembered; the start itself is unaffected
      }
    },
  };
}

export type TileNote = { text: string; /** It cannot be chosen. */ off?: boolean; warn?: boolean };

/** `noteOf`: what else there is to say on an account's tile. */
export function AccountTiles({ choices, chosen, onChoose, noteOf }: { choices: readonly Account[]; chosen: string | null; onChoose: (id: string) => void; noteOf?: (account: Account) => TileNote | null }) {
  const usage = useUsage();
  const now = useNow(USAGE_TICK_MS);
  return (
    <div className="accpick" role="radiogroup" aria-label="Account">
      {choices.map((account) => {
        const known = usage?.accounts.find((a) => a.id === account.id);
        const s = known && summaryOf(known, now);
        const note = noteOf?.(account);
        return (
          <button key={account.id} type="button" role="radio" aria-checked={account.id === chosen} disabled={note?.off} className={'accpick__one agent-' + account.cli + (account.id === chosen ? ' is-selected' : '')} style={colorStyle(account.color)} onClick={() => onChoose(account.id)}>
            <span className="accpick__name">{account.name}</span>
            {s && (
              <>
                <span className={'accpick__used' + (s.stale ? ' is-stale' : '')}>
                  {s.percent === null ? (
                    s.note || 'not known'
                  ) : (
                    <>
                      <span className={'mono unum unum--' + s.tone}>{s.figure}</span>
                      {/* (nearly full: when it resets is the thing to know) */}
                      {s.note === '' ? ' used' : <span className="accpick__note">, {s.stale ? s.note : 'resets ' + s.note}</span>}
                    </>
                  )}
                </span>
                <UsageBar percent={s.percent} tone={s.tone} />
              </>
            )}
            {note && <span className={'accpick__say' + (note.warn ? ' accpick__say--warn' : '')}>{note.text}</span>}
          </button>
        );
      })}
    </div>
  );
}
