import { Button } from '../Button.tsx';
import { useSignIn } from './useSignIn.ts';

/** Signs in to an account; while that is under way, the way back to it. */
export function SignInButton({ account, signingIn, again = false, onLeave }: { account: string; signingIn: boolean; /** it is signed in already, as far as is known */ again?: boolean; onLeave?: () => void }) {
  const { signIn, busy } = useSignIn();
  return (
    <Button size="sm" variant={again ? 'ghost' : 'primary'} busy={busy} onClick={() => void signIn(account).then(onLeave)}>
      {signingIn ? 'Open the sign-in' : again ? 'Sign in again' : 'Sign in'}
    </Button>
  );
}
