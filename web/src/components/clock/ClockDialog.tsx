import { useState } from 'react';
import type { FormEvent } from 'react';
import { CLOCK_MESSAGE, CLOCK_MESSAGE_MAX } from '../../../../shared/api.ts';
import type { Session } from '../../../../shared/api.ts';
import { cancelClock, errorText, setClock } from '../../api.ts';
import { formatMoment } from '../../format.ts';
import { useNow } from '../../hooks/useNow.ts';
import { clockForm, clockInput, clockLook, resetFor } from '../../lib/clock.ts';
import type { ClockForm } from '../../lib/clock.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import './clock.css';

const FORM_ID = 'clock-form';
const CANCEL = { set: 'Cancel it', claude: 'Do not step in', limit: 'Dismiss', unsent: 'Dismiss' } as const;

/** Sends a message to a session later: at a time, after a while, or when its limit resets. Also changes and cancels what is set. */
export function ClockDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const { upsert } = useSessions();
  const now = useNow(1000);
  const reset = resetFor(session, useUsage(), now);
  const { clock } = session;
  const [form, setForm] = useState<ClockForm>(() => clockForm(clock, reset, now, CLOCK_MESSAGE));
  const [busy, setBusy] = useState<'set' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const change = (part: Partial<ClockForm>) => {
    setError(null);
    setForm((before) => ({ ...before, ...part }));
  };
  // (the reset came while the dialog was open)
  const when = form.when === 'reset' && reset === null ? 'after' : form.when;

  async function run(what: 'set' | 'cancel', call: () => Promise<Session>) {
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
    else void run('set', () => setClock(session.id, input));
  }

  return (
    <Modal
      title="Send later"
      jp="予約"
      onClose={onClose}
      footer={
        <>
          {clock && (
            <Button variant="danger" busy={busy === 'cancel'} disabled={busy !== null} onClick={() => void run('cancel', () => cancelClock(session.id))}>
              {CANCEL[clock.state]}
            </Button>
          )}
          <Button variant="primary" type="submit" form={FORM_ID} busy={busy === 'set'} disabled={busy !== null}>
            {clock?.state === 'set' ? 'Change' : 'Set'}
          </Button>
        </>
      }
    >
      <form className="clockdlg" id={FORM_ID} onSubmit={submit} noValidate>
        {clock && <p className={'clockdlg__now clockdlg__now--' + clock.state}>{clockLook(clock, now).words}</p>}
        <fieldset className="clockdlg__when">
          <legend>When</legend>
          <div className="clockdlg__choices">
            {reset && (
              <Button size="sm" pressed={when === 'reset'} onClick={() => change({ when: 'reset' })}>
                At the reset
              </Button>
            )}
            <Button size="sm" pressed={when === 'after'} onClick={() => change({ when: 'after' })}>
              After
            </Button>
            <Button size="sm" pressed={when === 'at'} onClick={() => change({ when: 'at' })}>
              At a time
            </Button>
          </div>
          <div className="clockdlg__time">
            {when === 'reset' && reset && <p>A minute after the limit resets at {formatMoment(Date.parse(reset.resetsAt!), now)}.</p>}
            {when === 'after' && (
              <>
                <TextField label="Hours" type="number" inputMode="numeric" min={0} max={743} value={form.hours} onChange={(e) => change({ hours: e.target.value })} />
                <TextField label="Minutes" type="number" inputMode="numeric" min={0} max={59} value={form.minutes} onChange={(e) => change({ minutes: e.target.value })} />
              </>
            )}
            {when === 'at' && <TextField label="Date and time" type="datetime-local" value={form.at} onChange={(e) => change({ at: e.target.value })} />}
          </div>
        </fieldset>
        <TextField label="Message" prefix=">" value={form.message} maxLength={CLOCK_MESSAGE_MAX} onChange={(e) => change({ message: e.target.value })} autoComplete="off" enterKeyHint="done" />
        {error && (
          <p className="clockdlg__error" role="alert">
            {error}
          </p>
        )}
        <p className="clockdlg__note">It only goes to an empty prompt. If there is a question on the screen, or text in the input box, it is not sent and the session says so. Typing in the session before then cancels it.</p>
      </form>
    </Modal>
  );
}
