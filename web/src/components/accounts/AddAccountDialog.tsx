import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { ACCOUNT_NAME_MAX } from '../../../../shared/api.ts';
import type { AccountPlan } from '../../../../shared/api.ts';
import { addAccount, errorText, planAccount } from '../../api.ts';
import { accountsOf, sharedWords } from '../../lib/accounts.ts';
import { showAddAccount, useAccounts, useAddAccountOpen } from '../../stores/accounts.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import { Toggle } from '../Toggle.tsx';
import { useSignIn } from './useSignIn.ts';
import './Accounts.css';

/** After the last letter; the folder in the text follows the name. */
const PLAN_DELAY_MS = 200;

/** A second sign-in for Claude Code: a name, and whether it uses the first one's setup. Then its sign-in opens in a terminal. */
function AddAccount({ onClose }: { onClose: () => void }) {
  const formId = useId();
  const first = accountsOf(useAccounts(), 'claude')[0]?.name ?? 'Claude';
  const { signIn } = useSignIn();
  const [name, setName] = useState('');
  const [share, setShare] = useState(true);
  const [plan, setPlan] = useState<AccountPlan | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const named = name.trim();

  useEffect(() => {
    const aborter = new AbortController();
    const timer = window.setTimeout(() => void planAccount(named, aborter.signal).then(setPlan, () => {}), plan === null ? 0 : PLAN_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      aborter.abort();
    };
  }, [named]);
  useEffect(() => setError(null), [named, share]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (named === '' || saving) return;
    setSaving(true);
    setError(null);
    try {
      const account = await addAccount({ cli: 'claude', name: named, share });
      onClose();
      await signIn(account.id); // (should it not start, the account is in the list with a button for it)
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Add account"
      jp="アカウント追加"
      onClose={onClose}
      footer={
        <>
          {error && (
            <p className="newsess__error" role="alert">
              {error}
            </p>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={named === ''} busy={saving}>
            Add and sign in
          </Button>
        </>
      }
    >
      <form id={formId} className="addacc" onSubmit={(e) => void submit(e)}>
        <p>
          Another Claude Code account beside <strong>{first}</strong>. Sign in once, see its limits under Usage, and pick it when you start a session.
        </p>
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={ACCOUNT_NAME_MAX} placeholder="Work" hint="Only for you, to tell them apart." autoComplete="off" spellCheck={false} data-autofocus />
        <Toggle
          checked={share}
          onChange={setShare}
          label={`Share settings, skills and history with ${first}`}
          hint="Both work the same way, and one can continue the other's conversations. Turn it off for an employer's account."
        />
        <section className="addacc__next" aria-label="What happens next">
          <h3 className="addacc__title">What happens next</h3>
          <ol>
            <li>
              TDZ makes a folder for it{named !== '' && plan && <>, <span className="mono">{plan.display}</span></>}.{' '}
              {!share
                ? `It starts empty: nothing of ${first} is used.`
                : plan && plan.shares.length > 0
                  ? `It gets links to ${first}'s ${sharedWords(plan.shares)}. ${first}'s own folder is not changed.`
                  : `What ${first} has is linked there. ${first}'s own folder is not changed.`}
            </li>
            <li>Claude Code's own sign-in opens in a terminal. TDZ does not see your login.</li>
            <li>Its limits show up under Usage, and New session lets you choose the account.</li>
          </ol>
        </section>
      </form>
    </Modal>
  );
}

/** Drawn once for the whole app, above whatever asked for it. */
export function AddAccountDialog() {
  return useAddAccountOpen() ? <AddAccount onClose={() => showAddAccount(false)} /> : null;
}
