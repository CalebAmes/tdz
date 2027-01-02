import { useState } from 'react';
import type { FormEvent } from 'react';
import { CLOCK_MESSAGE_MAX } from '../../../../shared/api.ts';
import type { Session } from '../../../../shared/api.ts';
import { cancelClock, errorText, setClock } from '../../api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { clockForm, clockInput, clockLook, clockOf, clockTime, resetFor } from '../../lib/clock.ts';
import type { ClockForm } from '../../lib/clock.ts';
import { isOwn } from '../../lib/sessionUsage.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
import { TextField } from '../TextField.tsx';
import './clock.css';

/** What goes to a session later, and when: one line until it is opened, or something is set. `alone`: there is nothing else beside it. */
export function SendLater({ session, alone, onDone }: { session: Session; alone: boolean; onDone: () => void }) {
  const { upsert } = useSessions();
  const now = useNow(1000);
  const reset = resetFor(session, useUsage(), now);
  const clock = clockOf(session);
  const own = clock !== null && (alone || isOwn(clock)) ? clock : null;
  const [open, setOpen] = useState(alone || own !== null);
  const [form, setForm] = useState<ClockForm>(() => clockForm(clock, reset, now));
  const [busy, setBusy] = useState<'save' | 'off' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = (part: Partial<ClockForm>) => {
    setError(null);
    setForm((before) => ({ ...before, ...part }));
  };
  // (the reset came while the dialog was open)
  const when = reset === null ? 'at' : form.when;
  const waits = own?.state === 'set' || own?.state === 'claude';

  async function run(what: 'save' | 'off', call: () => Promise<Session>) {
    setBusy(what);
    try {
      upsert(await call());
      if (what === 'save') return onDone();
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(null);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const input = clockInput({ ...form, when }, Date.now());
    if (typeof input === 'string') setError(input);
    else void run('save', () => setClock(session.id, input));
  }

  const look = own && clockLook(own, now);
  return (
    <section className="later" aria-label="Send later">
      {!alone && (
        <button type="button" className="later__row" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="usec__title">Send later</span>
          {look && <span className={'later__now later__now--' + look.tone}>{look.figure}</span>}
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      )}
      {open && (
        <form className="later__form" onSubmit={submit} noValidate>
          {own && look && own.state !== 'set' && <p className={'later__why later__now--' + look.tone}>{look.words}</p>}
          <TextField label="Message" value={form.message} maxLength={CLOCK_MESSAGE_MAX} onChange={(e) => change({ message: e.target.value })} autoComplete="off" enterKeyHint="done" />
          {reset && (
            <div className="later__choices" role="group" aria-label="When">
              <Button size="sm" pressed={when === 'reset'} onClick={() => change({ when: 'reset' })}>
                {'Limit reset, ' + clockTime(Date.parse(reset.resetsAt!), now)}
              </Button>
              <Button size="sm" pressed={when === 'at'} onClick={() => change({ when: 'at' })}>
                Other time
              </Button>
            </div>
          )}
          {when === 'at' && <TextField label="Time" type="datetime-local" value={form.at} onChange={(e) => change({ at: e.target.value })} />}
          {error && (
            <p className="later__error" role="alert">
              {error}
            </p>
          )}
          <div className="later__acts">
            {own && (
              <Button size="sm" variant="ghost" busy={busy === 'off'} disabled={busy !== null} onClick={() => void run('off', () => cancelClock(session.id))}>
                {waits ? 'Turn off' : 'Dismiss'}
              </Button>
            )}
            <Button size="sm" variant="primary" type="submit" busy={busy === 'save'} disabled={busy !== null}>
              Save
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
