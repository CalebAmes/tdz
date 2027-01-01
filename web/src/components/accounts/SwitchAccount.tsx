// Moving a running Claude session to another account: the dialog that asks, what stands over the terminal meanwhile, and what
// is said when it did not work.
import { useEffect, useState } from 'react';
import type { Account, Session, SwitchCheck } from '../../../../shared/api.ts';
import { errorText, getSwitchCheck } from '../../api.ts';
import { useSessionActions } from '../../hooks/useSessionActions.ts';
import { accountsOf, looksLikeSameLogin } from '../../lib/accounts.ts';
import { switchLines } from '../../lib/switching.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { AccountTiles } from './AccountChoice.tsx';
import type { TileNote } from './AccountChoice.tsx';
import './Accounts.css';

/** A turn may end, and a first message be sent, while the dialog is open. */
const CHECK_MS = 2000;

/** What the server says about switching this session, asked again while it is open. */
function useSwitchCheck(sessionId: string): { check: SwitchCheck | null; error: string | null } {
  const [answer, setAnswer] = useState<{ check: SwitchCheck | null; error: string | null }>({ check: null, error: null });
  useEffect(() => {
    const gone = new AbortController();
    let timer = 0;
    const ask = () =>
      getSwitchCheck(sessionId, gone.signal)
        .then((check) => setAnswer({ check, error: null }))
        .catch((err: unknown) => {
          if (!gone.signal.aborted) setAnswer((before) => (before.check ? before : { check: null, error: errorText(err) }));
        })
        .finally(() => {
          if (!gone.signal.aborted) timer = window.setTimeout(ask, CHECK_MS);
        });
    void ask();
    return () => {
      gone.abort();
      window.clearTimeout(timer);
    };
  }, [sessionId]);
  return answer;
}

export function SwitchAccountDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const choices = accountsOf(useAccounts(), 'claude');
  const usage = useUsage();
  const actions = useSessionActions();
  const { check, error } = useSwitchCheck(session.id);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const readingOf = (id: string | null) => usage?.accounts.find((account) => account.id === id)?.reading ?? null;
  function noteOf(account: Account): TileNote | null {
    if (account.id === session.account) return { text: 'It runs here now', off: true };
    const problem = check?.accounts.find(({ id }) => id === account.id)?.problem;
    if (problem) return { text: problem, off: true };
    const [here, there] = [readingOf(session.account), readingOf(account.id)];
    if (here && there && looksLikeSameLogin(here, there)) return { text: 'Looks like the same login as now: switching would change nothing', warn: true };
    return check === null || check.problem !== null ? { text: '', off: true } : null;
  }
  const open = choices.filter((account) => !noteOf(account)?.off);
  // (only one to go to: that one is meant)
  const target = open.find((account) => account.id === picked) ?? (open.length === 1 ? open[0]! : null);
  const ready = check !== null && check.problem === null && target !== null;

  async function go(when: 'turn-end' | 'now') {
    if (!target) return;
    setBusy(true);
    if (await actions.switchTo(session.id, target.id, when)) onClose();
    else setBusy(false);
  }

  return (
    <Modal
      title="Switch account"
      accent="amber"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} data-autofocus>
            Cancel
          </Button>
          {ready && check.working ? (
            <>
              <Button variant="danger" className="switchacc__now" onClick={() => void go('now')} disabled={busy}>
                Switch now
              </Button>
              <Button variant="primary" onClick={() => void go('turn-end')} disabled={busy}>
                Switch when the turn ends
              </Button>
            </>
          ) : (
            <Button variant="primary" onClick={() => void go('now')} disabled={!ready || busy}>
              {target ? 'Switch to ' + target.name : 'Switch'}
            </Button>
          )}
        </>
      }
    >
      <div className="switchacc">
        <AccountTiles choices={choices} chosen={target?.id ?? session.account} onChoose={setPicked} noteOf={noteOf} />
        {(error ?? check?.problem) && (
          <p className="switchacc__problem" role="alert">
            {check?.problem ?? 'Could not ask the server: ' + error}
          </p>
        )}
        {ready && check.working && (
          <p className="switchacc__turn">Claude is in the middle of a turn. Switching now cuts it off; the conversation is kept, and you can tell Claude to go on.</p>
        )}
        {ready && (
          <ul className="switchacc__what">
            {switchLines(check, target.name).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {check !== null && check.problem === null && target === null && open.length > 0 && <p className="switchacc__problem">Choose the account this session goes on in. Only this session moves.</p>}
      </div>
    </Modal>
  );
}

const useName = () => {
  const accounts = useAccounts();
  return (id: string) => accounts.find((account) => account.id === id)?.name ?? 'the other account';
};

/** Above the terminal: waiting for the turn's end, done, or not done while the session goes on as before. */
export function SwitchNotice({ session }: { session: Session }) {
  const actions = useSessionActions();
  const nameOf = useName();
  const { switching } = session;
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
              Switches to <strong>{to}</strong> when this turn ends.
            </span>
            <span className="signin__acts">
              <Button size="sm" variant="ghost" onClick={() => void actions.switchTo(session.id, switching.to, 'now')}>
                Switch now
              </Button>
              {close('Cancel')}
            </span>
          </>
        )}
        {switching.phase === 'opened' && (
          <>
            <span>
              Now on <strong>{to}</strong>. If Claude asks about the account, choose to continue in a copy.
            </span>
            <span className="signin__acts">{close('OK')}</span>
          </>
        )}
        {switching.phase === 'failed' && (
          <>
            <span>
              Not switched to <strong>{to}</strong>. {switching.reason}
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
