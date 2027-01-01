import { useState } from 'react';
import type { Account } from '../../../../shared/api.ts';
import { errorText, removeAccount, renameAccount } from '../../api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { liveIn, signInOf } from '../../lib/accounts.ts';
import { percentText, summaryOf } from '../../lib/usage.ts';
import { receiveAccounts, showAddAccount, useAccounts } from '../../stores/accounts.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { TextField } from '../TextField.tsx';
import { useToast } from '../Toaster.tsx';
import { USAGE_TICK_MS } from '../usage/UsageDetails.tsx';
import { UsageMark } from '../usage/UsageFigure.tsx';
import { SignInButton } from './SignInButton.tsx';
import './Accounts.css';

function Row({ account, onRemove }: { account: Account; onRemove: () => void }) {
  const accounts = useAccounts();
  const { sessions } = useSessions();
  const usage = useUsage()?.accounts.find((a) => a.id === account.id);
  const now = useNow(USAGE_TICK_MS);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const signingIn = signInOf(sessions, account.id) !== null;
  const signedOut = usage?.problem?.kind === 'signed-out';
  const running = liveIn(sessions, account.id);

  async function rename(name: string) {
    if (name === '' || name === account.name) return setDraft(null);
    try {
      const renamed = await renameAccount(account.id, name);
      receiveAccounts(accounts.map((a) => (a.id === renamed.id ? renamed : a)));
      setDraft(null);
    } catch (err) {
      setError(errorText(err));
    }
  }

  const summary = usage && summaryOf(usage, now);
  const state = signingIn ? 'signing in' : signedOut ? 'not signed in' : summary ? (summary.percent === null ? summary.note : percentText(summary.percent) + ' used') : '';
  const facts = [state, running > 0 ? running + (running === 1 ? ' session running' : ' sessions running') : ''].filter(Boolean).join(' · ');
  return (
    <li className="accs__row">
      <div className="accs__what">
        {draft === null ? (
          <>
            <UsageMark of={account} />
            <span className="accs__name">{account.name}</span>
            <span className="accs__facts">{facts}</span>
            <span className="accs__place">
              {account.display === null ? 'The one you had already' : <span className="mono">{account.display}</span>}
              {account.display !== null && (account.shared ? ' · shares settings, skills and history' : ' · shares nothing')}
            </span>
          </>
        ) : (
          <form
            className="accs__rename"
            onSubmit={(e) => {
              e.preventDefault();
              void rename(draft.trim());
            }}
          >
            <TextField
              label="Name"
              autoFocus
              value={draft}
              maxLength={40}
              error={error ?? undefined}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(null);
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <Button size="sm" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" type="submit">
              Save
            </Button>
          </form>
        )}
      </div>
      {draft === null && (
        <div className="accs__actions">
          {account.cli === 'claude' && (account.folder !== null || signedOut || signingIn) && <SignInButton account={account.id} signingIn={signingIn} again={!signedOut && !signingIn} />}
          <Button
            size="sm"
            onClick={() => {
              setError(null);
              setDraft(account.name);
            }}
            aria-label={'Rename ' + account.name}
          >
            Rename
          </Button>
          {account.folder !== null && (
            <Button size="sm" variant="danger" onClick={onRemove} aria-label={'Remove ' + account.name}>
              Remove
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** The accounts on the System page: add, rename, sign in, remove. A CLI the usage display leaves out is left out here too, unless it is the one accounts are added to. */
export function AccountsList() {
  const accounts = useAccounts();
  const usage = useUsage();
  const { sessions } = useSessions();
  const notify = useToast();
  const [removing, setRemoving] = useState<Account | null>(null);
  const shown = accounts.filter((account) => account.cli === 'claude' || usage?.accounts.some((a) => a.cli === account.cli));

  async function remove(account: Account) {
    setRemoving(null);
    try {
      await removeAccount(account.id);
      receiveAccounts(accounts.filter((a) => a.id !== account.id));
    } catch (err) {
      notify('Could not remove ' + account.name + ': ' + errorText(err));
    }
  }
  function ask(account: Account) {
    const running = liveIn(sessions, account.id) > 0 || signInOf(sessions, account.id) !== null;
    if (running) notify('A session still runs in ' + account.name + '. Stop it first, then remove the account.');
    else setRemoving(account);
  }

  return (
    <div className="accs">
      <ul className="accs__list">
        {shown.map((account) => (
          <Row key={account.id} account={account} onRemove={() => ask(account)} />
        ))}
      </ul>
      <Button variant="primary" size="sm" className="accs__add" onClick={() => showAddAccount(true)}>
        + Add account
      </Button>
      {removing && (
        <ConfirmDialog title="Remove account" confirmLabel="Remove" onCancel={() => setRemoving(null)} onConfirm={() => void remove(removing)}>
          <p>
            TDZ forgets <strong>{removing.name}</strong> and no longer shows it. Its folder <strong className="mono">{removing.display}</strong> stays as it is, with the sign-in in it: delete it yourself if you do not want it any more.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
