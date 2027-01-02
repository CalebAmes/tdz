// What is said around the terminal of a session that moves to another account: that it will, that it did not, and how to get it back.
import { useEffect, useState } from 'react';
import type { Session } from '../../../../shared/api.ts';
import { useSessionActions } from '../../hooks/useSessionActions.ts';
import { shortProblem, switchOffer } from '../../lib/switching.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { Button } from '../Button.tsx';
import { SessionUsageDialog } from '../usage/SessionUsageDialog.tsx';
import './Accounts.css';

/** How long "Now on ..." stays. */
const OPENED_MS = 60_000;

const useName = () => {
  const accounts = useAccounts();
  return (id: string) => accounts.find((account) => account.id === id)?.name ?? 'the other account';
};

/** It stopped on a limit and was not moved by itself, because that would end what it runs in the background: the person may. */
export function StaysNotice({ session }: { session: Session }) {
  const offer = switchOffer(session, useAccounts());
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<string | null>(null);
  const limit = session.clock?.limit?.resetsAt ?? null;
  const shown = session.clock?.stays === true && !session.switching && offer === 'yes' && seen !== limit;
  return (
    <>
      {shown && (
        <div className="signin signin--not" role="status">
          <div className="signin__head">
            <span>Not switched: something runs in the background.</span>
            <span className="signin__acts">
              <Button size="sm" variant="ghost" onClick={() => setSeen(limit)}>
                OK
              </Button>
              <Button size="sm" onClick={() => setOpen(true)}>
                Switch
              </Button>
            </span>
          </div>
        </div>
      )}
      {open && <SessionUsageDialog session={session} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Above the terminal: waiting for the turn's end, done, or not done while the session goes on as before. */
export function SwitchNotice({ session }: { session: Session }) {
  const actions = useSessionActions();
  const nameOf = useName();
  const { switching } = session;
  // That it is done needs no answer: it goes by itself (and with the first message, which the server sees).
  const opened = switching?.phase === 'opened';
  useEffect(() => {
    if (!opened) return;
    const timer = window.setTimeout(() => void actions.dismissSwitch(session.id), OPENED_MS);
    return () => window.clearTimeout(timer);
  }, [opened, actions, session.id]);
  if (!switching || switching.phase === 'switching') return null;
  const to = nameOf(switching.to);
  const close = (label: string) => (
    <Button size="sm" variant="ghost" onClick={() => void actions.dismissSwitch(session.id)}>
      {label}
    </Button>
  );
  return (
    <div className={'signin signin--' + (switching.phase === 'waiting' ? 'wait' : switching.phase === 'failed' ? 'not' : 'ready')} role="status">
      <div className="signin__head">
        {switching.phase === 'waiting' && (
          <>
            <span>
              Switching to <strong>{to}</strong> after this turn.
            </span>
            <span className="signin__acts">
              <Button size="sm" variant="ghost" onClick={() => void actions.switchTo(session.id, switching.to, 'now')}>
                Now
              </Button>
              {close('Cancel')}
            </span>
          </>
        )}
        {switching.phase === 'opened' && (
          <>
            <span>
              Now on <strong>{to}</strong>.
            </span>
            <span className="signin__acts">{close('OK')}</span>
          </>
        )}
        {switching.phase === 'failed' && (
          <>
            <span>
              Couldn't switch to <strong>{to}</strong>. {shortProblem(switching.reason ?? '')}.
            </span>
            <span className="signin__acts">{close('OK')}</span>
          </>
        )}
      </div>
    </div>
  );
}

/** The veil over the terminal while Claude is closed and opened again; null when it is not. */
export function useSwitchVeil(session: Session | undefined): string | null {
  const nameOf = useName();
  return session?.switching?.phase === 'switching' ? nameOf(session.switching.to) : null;
}

/** In the place of the exit banner's actions, when the session ended because the other account did not take it. */
export function ReopenButton({ session }: { session: Session }) {
  const actions = useSessionActions();
  const nameOf = useName();
  const [busy, setBusy] = useState(false);
  if (session.switching?.phase !== 'failed') return null;
  return (
    <Button
      size="sm"
      variant="primary"
      busy={busy}
      onClick={() => {
        setBusy(true);
        void actions.switchBack(session.id).finally(() => setBusy(false));
      }}
    >
      Reopen on {nameOf(session.switching.from)}
    </Button>
  );
}
