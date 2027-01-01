// Around the terminal of a sign-in: what to do while it runs, and how it went.
import { useNavigate } from 'react-router-dom';
import type { Account, Session, UsageAccount } from '../../../../shared/api.ts';
import { useNewSessionLink } from '../../hooks/useNewSessionLink.ts';
import { useNow } from '../../hooks/useNow.ts';
import { useSessionActions } from '../../hooks/useSessionActions.ts';
import { accountsOf, looksLikeSameLogin, signInState } from '../../lib/accounts.ts';
import { percentText, problemWords, usedPercent } from '../../lib/usage.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
import { USAGE_TICK_MS } from '../usage/UsageDetails.tsx';
import { UsageMark } from '../usage/UsageFigure.tsx';
import { useSignIn } from './useSignIn.ts';
import './Accounts.css';

/** Above the terminal while the sign-in runs. */
export function SignInGuide({ session }: { session: Session }) {
  const accounts = useAccounts();
  const account = accounts.find((a) => a.id === session.account);
  const others = accounts.filter((a) => a.cli === account?.cli && a.id !== account.id);
  return (
    <div className="signin">
      <p>
        <strong>Sign in{account && ' to ' + account.name}:</strong> a browser opens on the computer TDZ runs on.
        {others.length > 0 && <> Check which account it is in: for a different one than {others.length === 1 ? others[0]!.name : 'the others'}, sign out of claude.ai there first, or open the link in a private window.</>}
      </p>
      <p>On another device, open the link below, sign in, and paste the code you get into the terminal.</p>
    </div>
  );
}

const limitsText = (usage: UsageAccount, now: number) => (usage.reading?.limits ?? []).map((limit) => limit.name + ' ' + percentText(usedPercent(limit, now))).join(' · ');

/** In the place of the exit banner, once it is over. */
export function SignInResult({ session, listPath }: { session: Session; listPath: string }) {
  const accounts = useAccounts();
  const usage = useUsage();
  const now = useNow(USAGE_TICK_MS);
  const navigate = useNavigate();
  const actions = useSessionActions();
  const { signIn, busy } = useSignIn();
  const startSession = useNewSessionLink({ pathname: listPath, search: '', hash: '' });
  const account = accounts.find((a) => a.id === session.account);
  const name = account?.name ?? 'This account';
  const reading = usage?.accounts.find((a) => a.id === session.account);
  const state = account ? signInState(session, reading) : 'unknown';

  /** The sign-in has done its work: it does not stay behind in the list. (Gone elsewhere first, so that this page does not say it is missing.) */
  async function leave(go: () => unknown) {
    await go();
    await actions.remove(session.id);
  }

  if (state === 'signing-in') return null;
  if (state === 'reading') {
    return (
      <div className="signin" role="status">
        <p className="cursor">Reading the limits of {name}</p>
      </div>
    );
  }
  if (state === 'ready') {
    return (
      <div className="signin signin--ready" role="status">
        <p className="signin__head">
          {account && <UsageMark of={account} />}
          <strong>{name} is ready.</strong> {reading && <span className="mono">{limitsText(reading, now)}</span>}
        </p>
        <SameLogin account={account!} usage={reading} all={usage?.accounts ?? []} />
        {account?.folder && <p>Two things are its own: MCP servers you added yourself have to be added again in a session of {name}, and it asks once more whether you trust a folder.</p>}
        <div className="signin__actions">
          <Button size="sm" onClick={() => void leave(() => navigate(listPath, { replace: true }))}>
            Done
          </Button>
          <Button size="sm" variant="primary" onClick={() => void leave(() => startSession(undefined, session.account!))}>
            Start a session
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="signin signin--not" role="status">
      <p>
        <strong>{name} is not signed in.</strong> {state === 'signed-out' ? 'The sign-in was not finished. Nothing else changed; you can do it any time, also from Usage.' : reading && problemWords(reading)}
      </p>
      <div className="signin__actions">
        <Button size="sm" onClick={() => void leave(() => navigate(listPath, { replace: true }))}>
          Later
        </Button>
        {account && (
          <Button size="sm" variant="primary" busy={busy} onClick={() => void leave(() => signIn(account.id))}>
            Sign in
          </Button>
        )}
      </div>
    </div>
  );
}

/** The browser was still signed in to the other account: easily done, and nothing else would say so. */
function SameLogin({ account, usage, all }: { account: Account; usage: UsageAccount | undefined; all: readonly UsageAccount[] }) {
  const others = accountsOf(useAccounts(), account.cli).filter((a) => a.id !== account.id);
  const twin = others.find((other) => {
    const reading = all.find((a) => a.id === other.id)?.reading;
    return usage?.reading && reading && looksLikeSameLogin(usage.reading, reading);
  });
  if (!twin) return null;
  return (
    <p className="signin__warn">
      Its limits are the same as {twin.name}'s. The browser was probably still signed in to that account: sign in again with the right one, from Usage or System.
    </p>
  );
}
