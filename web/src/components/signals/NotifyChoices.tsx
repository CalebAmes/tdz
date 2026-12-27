import type { Settings } from '../../../../shared/api.ts';
import { ServerSwitch } from '../ServerSwitch.tsx';

type Event = keyof Settings['notify'];

const CHOICES: { event: Event; label: string; hint: string }[] = [
  { event: 'needsInput', label: 'Needs you', hint: 'It asks a question or wants a permission: its hook said so, or TDZ read the question off its screen.' },
  { event: 'turnDone', label: 'Finished its turn', hint: 'It is done with what you asked and waits for your next prompt.' },
  { event: 'exited', label: 'Ended', hint: 'Its command exited: finished, failed, stopped or lost.' },
];

/**
 * Settings.notify: which events are worth telling the person about — as a toast in the app, a
 * browser notification and a push message. One choice for every device (it is the server that
 * sends the pushes).
 */
export function NotifyChoices() {
  return (
    <div className="sig__group accent-amber">
      {CHOICES.map(({ event, label, hint }) => (
        <ServerSwitch key={event} label={label} hint={hint} read={(s) => s.notify[event]} write={(on, s) => ({ notify: { ...s.notify, [event]: on } })} />
      ))}
    </div>
  );
}
