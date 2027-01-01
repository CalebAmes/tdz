import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { errorText, signInToAccount } from '../../api.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useToast } from '../Toaster.tsx';
import { estimateTerminalSize } from '../terminal/estimate.ts';

/** Starts the CLI's own sign-in for an account, or finds the one that runs, and goes to its terminal. */
export function useSignIn(): { signIn: (accountId: string) => Promise<void>; busy: boolean } {
  const navigate = useNavigate();
  const notify = useToast();
  const { upsert } = useSessions();
  const [busy, setBusy] = useState(false);
  async function signIn(accountId: string) {
    setBusy(true);
    try {
      const session = await signInToAccount(accountId, estimateTerminalSize() ?? {});
      upsert(session);
      navigate('/sessions/' + session.id);
    } catch (err) {
      notify('Could not start the sign-in: ' + errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return { signIn, busy };
}
