import { useState } from 'react';
import type { FormEvent } from 'react';
import { CLOCK_MESSAGE_MAX } from '../../../../shared/api.ts';
import type { Session } from '../../../../shared/api.ts';
import { cancelClock, errorText, setClock } from '../../api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { clockForm, clockInput, clockLook, clockTime, resetFor } from '../../lib/clock.ts';
import type { ClockForm } from '../../lib/clock.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import './clock.css';

const FORM_ID = 'clock-form';

/** What goes to a session later, and when. */
export function ClockDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const { upsert } = useSessions();
  const now = useNow(1000);
  const reset = resetFor(session, useUsage(), now);
  const { clock } = session;
  const [form, setForm] = useState<ClockForm>(() => clockForm(clock, reset, now));
  const [busy, setBusy] = useState<'save' | 'off' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = (part: Partial<ClockForm>) => {
    setError(null);
    setForm((before) => ({ ...before, ...part }));
  };
  // (the reset came while the dialog was open)
  const when = reset === null ? 'at' : form.when;
  const waits = clock?.state === 'set' || clock?.state === 'claude';

  async function run(what: 'save' | 'off', call: () => Promise<Session>) {
    setBusy(what);
    try {
      upsert(await call());
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(null);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const input = clockInput({ ...form, when }, Date.now());
    if (typeof input === 'string') setError(input);
    else void run('save', () => setClock(session.id, input));
  }

  return (
    <Modal
      title="Send later"
      accent="amber"
      onClose={onClose}
      footer={
        <>
          {clock && (
            <Button variant="ghost" busy={busy === 'off'} disabled={busy !== null} onClick={() => void run('off', () => cancelClock(session.id))}>
              {waits ? 'Turn off' : 'Dismiss'}
            </Button>
          )}
          <Button variant="primary" type="submit" form={FORM_ID} busy={busy === 'save'} disabled={busy !== null}>
            Save
          </Button>
        </>
      }
    >
      <form className="clockdlg" id={FORM_ID} onSubmit={submit} noValidate>
        {clock && clock.state !== 'set' && <p className={'clockdlg__now clockdlg__now--' + clock.state}>{clockLook(clock, now).words}</p>}
        <TextField label="Message" value={form.message} maxLength={CLOCK_MESSAGE_MAX} onChange={(e) => change({ message: e.target.value })} autoComplete="off" enterKeyHint="done" />
        {reset && (
          <div className="clockdlg__choices" role="group" aria-label="When">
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
          <p className="clockdlg__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
