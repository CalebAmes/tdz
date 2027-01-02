import { useState } from 'react';
import type { ReactNode } from 'react';
import type { AtLimitChoice, Session } from '../../../../shared/api.ts';
import { atLimitNow } from '../../../../shared/limits.ts';
import { chooseAtLimit, errorText } from '../../api.ts';
import { useServerLink } from '../../hooks/useServerLink.ts';
import { accountsOf } from '../../lib/accounts.ts';
import { differs } from '../../lib/sessionUsage.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useServerSettings } from '../../stores/settings.tsx';
import { Toggle } from '../Toggle.tsx';
import './AtLimit.css';

const LABELS: Record<keyof AtLimitChoice, string> = { autoSwitch: 'Switch to another account', autoContinue: 'Continue after the reset' };

/**
 * What a Claude Code session does at a usage limit: for one session, or without one the default that every session follows until it
 * is given a choice of its own. Each switch counts at once. `children`: what is happening now.
 */
export function AtLimit({ session, children }: { session?: Session; children?: ReactNode }) {
  const online = useServerLink().status === 'online';
  const { settings, saving, patch } = useServerSettings();
  const { upsert } = useSessions();
  const several = accountsOf(useAccounts(), 'claude').length > 1;
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const keys: (keyof AtLimitChoice)[] = several ? ['autoSwitch', 'autoContinue'] : ['autoContinue'];
  const values = settings && (session ? atLimitNow(settings, session) : settings);

  async function choose(key: keyof AtLimitChoice, on: boolean) {
    if (!session) return setRefused(await patch({ [key]: on }));
    setBusy(true);
    try {
      upsert(await chooseAtLimit(session.id, { [key]: on }));
      setRefused(null);
    } catch (err) {
      setRefused(errorText(err));
    }
    setBusy(false);
  }

  return (
    <section className="atlimit" aria-label={session ? 'At a limit, this session' : 'At a limit, default for sessions'}>
      <header className="usec__head">
        <h3 className="usec__title">At a limit</h3>
        <span className="usec__aside">{!session ? 'Default for sessions' : differs(settings, session, keys) ? 'Only this session' : 'This session'}</span>
      </header>
      {children}
      {keys.map((key) => (
        <Toggle key={key} label={LABELS[key]} checked={online && values ? values[key] : null} disabled={saving || busy} onChange={(on) => void choose(key, on)} />
      ))}
      {refused && (
        <p className="atlimit__refused" role="alert">
          Not changed: {refused}
        </p>
      )}
    </section>
  );
}
