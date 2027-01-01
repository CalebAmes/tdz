import { useWords } from '../../hooks/useTheme.ts';
import { Panel } from '../Panel.tsx';
import { HookChoices } from './HookChoices.tsx';
import { NotifyChoices } from './NotifyChoices.tsx';
import { PushSetup } from './PushSetup.tsx';
import { ThisBrowser } from './ThisBrowser.tsx';
import './Signals.css';

/**
 * SIGNALS on the System page: how TDZ tells the person that a session wants them (which events,
 * and on this device: notifications, sound, push), and whether it may pass its hooks to the CLIs
 * so they can say so themselves.
 */
export function SignalsPanel() {
  const words = useWords();
  return (
    <>
      <Panel title="Signals" jp="合図" accent="amber" className="sig">
        <p className="sys__lead dim">
          {`When a session wants you, its card says ${words('NEEDS YOU')} or ${words('YOUR TURN')}, and the tab shows a count and a dot. Beyond that, TDZ can tell you with a toast, a notification or a push message.`}
        </p>
        <h4 className="sig__head">Tell me when a session…</h4>
        <NotifyChoices />
        <p className="sys__note mono">one choice for every device · applies to toasts, notifications and push</p>

        <h4 className="sig__head">In this browser</h4>
        <ThisBrowser />

        <h4 className="sig__head">Push</h4>
        <PushSetup />
      </Panel>
      <Panel title="Agent hooks" jp="フック" accent="steel" className="sig">
        <p className="sys__lead dim">
          A hook lets the CLI itself say “I need you” the moment it does. TDZ passes its hook settings on the command line when it starts a session — it never edits the CLIs’ own config files. Off, TDZ still
          reads questions off the screen. A change applies to sessions started after it.
        </p>
        <HookChoices />
      </Panel>
    </>
  );
}
