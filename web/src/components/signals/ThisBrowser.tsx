import { useEffect, useMemo, useState } from 'react';
import { useDevicePref, writeDevicePref } from '../../lib/devicePrefs.ts';
import type { NotifyState } from '../../lib/notify.ts';
import { isIos } from '../../lib/push.ts';
import { sampleTick } from '../../lib/tick.ts';
import { Toggle } from '../Toggle.tsx';
import { readDeviceFacts, readNotifyState } from './device.ts';

const NOT_REMEMBERED = 'This browser does not let TDZ remember the choice (its storage is blocked).';

/** Why NOTIFY ME cannot be turned on, or what it does when it can. */
function notifyHint(state: NotifyState, on: boolean, ios: boolean, pushHere: boolean): string {
  switch (state) {
    case 'granted':
      if (!on) return 'Off. The browser already allows TDZ to show notifications.';
      return pushHere
        ? 'On. This device also gets push messages, so the notification comes from there (one, not two).'
        : 'On. While this tab is in the background a notification names the session that wants you; a click opens it.';
    case 'ask':
      return 'A notification while this tab is in the background. The browser will ask you to allow it.';
    case 'blocked':
      return 'Blocked by the browser for this site. Allow notifications in the browser’s site settings (the icon beside the address), then come back.';
    case 'insecure':
      return 'Browsers only show notifications for pages opened over https. Open TDZ through its https address.';
    case 'push-only':
      return 'On Android a page can only notify through push. Turn push on below: it covers this too.';
    case 'unsupported':
      return ios ? 'Safari has no notifications for a page in a tab. On an iPhone they arrive as push, from TDZ on the Home Screen — see below.' : 'This browser has no notifications for web pages.';
  }
}

/**
 * The choices that belong to this browser: NOTIFY ME (browser notifications while the tab is in
 * the background) and the sound. Both are off until asked for and are remembered on this device only.
 */
export function ThisBrowser() {
  const wants = useDevicePref('tdz.signal.notify') === '1';
  const sound = useDevicePref('tdz.signal.sound') === '1';
  const pushHere = useDevicePref('tdz.push.device') !== null;
  const ios = useMemo(() => isIos(readDeviceFacts()), []);
  const [state, setState] = useState(readNotifyState);
  const [problem, setProblem] = useState<string | null>(null);

  // the permission can be changed in the browser's own settings while this page is open
  useEffect(() => {
    const check = () => setState(readNotifyState());
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);

  async function setNotify(on: boolean) {
    setProblem(null);
    if (!on) {
      writeDevicePref('tdz.signal.notify', null);
      return;
    }
    if (readNotifyState() === 'ask') await Notification.requestPermission();
    const now = readNotifyState();
    setState(now);
    if (now === 'granted' && !writeDevicePref('tdz.signal.notify', '1')) setProblem(NOT_REMEMBERED);
    else if (now === 'ask') setProblem('The browser did not get an answer to its question. Try again and choose Allow.');
  }

  function setSound(on: boolean) {
    setProblem(null);
    if (!writeDevicePref('tdz.signal.sound', on ? '1' : null)) setProblem(NOT_REMEMBERED);
    else if (on) void sampleTick();
  }

  const on = wants && state === 'granted';
  return (
    <div className="sig__group accent-amber">
      <Toggle checked={on} onChange={(next) => void setNotify(next)} disabled={state !== 'granted' && state !== 'ask'} label="Notify me" hint={notifyHint(state, on, ios, pushHere)} />
      <Toggle checked={sound} onChange={setSound} label="Sound" hint="A short, soft tick when a session wants you. Browsers let a page make sound only after you have touched it since it was loaded." />
      {problem && (
        <p className="sig__problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
