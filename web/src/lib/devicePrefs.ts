// Choices that belong to this browser on this device, not to the server: whether it plays a sound
// and shows browser notifications, which of the server's push devices it is, what is folded away.
// Kept in localStorage; every reader in the page hears of a change (the System page flips a switch, the
// watcher obeys at once).
import { useSyncExternalStore } from 'react';

export type DevicePref =
  | 'tdz.signal.sound' // "1": a soft tick when a session wants the person
  | 'tdz.signal.notify' // "1": browser notifications while the page is hidden (needs the browser's permission too)
  | 'tdz.push.device' // the id of this device's push subscription on the server
  | 'tdz.nav.collapsed' // "1": the desktop sidebar is folded to a rail of icons
  | 'tdz.zen' // "1": zen mode (hooks/useZen.ts)
  | 'tdz.zen.theme' // its colors (lib/zen.ts); nothing stored is the first of them
  | 'tdz.tmux.folded' // "1": the TMUX section of the session lists is folded to its heading
  | 'tdz.ended.open'; // "1": the ended sessions are listed, not folded to one line

const listeners = new Set<() => void>();

export function readDevicePref(key: DevicePref): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage can be blocked: every choice is then "off"
  }
}

/** Null removes it. Returns false when it could not be stored (it then does not apply either: nothing would remember it). */
export function writeDevicePref(key: DevicePref, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    return false;
  }
  listeners.forEach((notify) => notify());
  return true;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // another tab of the app changed it
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** The stored value, kept current. */
export function useDevicePref(key: DevicePref): string | null {
  return useSyncExternalStore(subscribe, () => readDevicePref(key));
}
