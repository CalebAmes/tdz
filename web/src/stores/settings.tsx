// The server's settings (GET/PATCH /api/settings), shared by the whole app: the System page shows
// and changes them, and the signal watcher obeys Settings.notify on every page. Loaded once the
// server is reachable, told by it when they change (/ws/events), and read again now and then while the
// page is visible, so a switch flipped on another device arrives here too. The app's theme follows them.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Settings } from '../../../shared/api.ts';
import { errorText, getSettings, patchSettings } from '../api.ts';
import { isThemeId } from '../../../shared/themes.ts';
import { useServerLink } from '../hooks/useServerLink.ts';
import { showTheme } from '../hooks/useTheme.ts';
import { useVisiblePoll } from '../hooks/useVisiblePoll.ts';

const REFRESH_MS = 30_000;

export type SettingsStore = {
  /** Null until the server has said what they are (or while it cannot be reached before that): a switch then shows no position. */
  settings: Settings | null;
  /** Why they could not be read, in words for a person; null once they were. */
  error: string | null;
  /** A change is on its way to the server. */
  saving: boolean;
  /** Changes top-level settings (nested groups — notify, hooks — are sent whole). Answers null when the server took it,
   *  else why not: what was stays, and the switch that asked says so. */
  patch: (change: Partial<Settings>) => Promise<string | null>;
};

let hear: (settings: Settings) => void = () => {};
/** The events socket (stores/sessions.tsx) says they changed. */
export const receiveSettings = (settings: Settings): void => hear(settings);

const SettingsContext = createContext<SettingsStore | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const online = useServerLink().status === 'online';
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Counts the changes made from here: an answer that was asked for before the latest one is older
  // than what is on screen (a refresh that crossed a change) and is dropped.
  const epoch = useRef(0);
  /** How many changes are on their way: what is heard meanwhile may be from before them. */
  const pending = useRef(0);

  useEffect(() => {
    hear = (fresh) => {
      if (pending.current > 0) return;
      epoch.current++;
      setSettings(fresh);
    };
    return () => {
      hear = () => {};
    };
  }, []);
  useEffect(() => {
    if (isThemeId(settings?.theme)) showTheme(settings.theme);
  }, [settings]);

  const load = useCallback(async (signal?: AbortSignal) => {
    const asked = epoch.current;
    try {
      const fresh = await getSettings(signal);
      if (signal?.aborted || asked !== epoch.current) return;
      // the same answer keeps the same object, so nothing that depends on it runs again
      setSettings((prev) => (JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh));
      setError(null);
    } catch (err) {
      if (!signal?.aborted) setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (!online) return;
    const aborter = new AbortController();
    void load(aborter.signal);
    return () => aborter.abort();
  }, [online, load]);
  useVisiblePoll(() => void load(), REFRESH_MS, online && !saving);

  const patch = useCallback(async (change: Partial<Settings>) => {
    setSaving(true);
    epoch.current++;
    pending.current++;
    let failure: string | null = null;
    try {
      const fresh = await patchSettings(change);
      if (pending.current === 1) setSettings(fresh); // (else the answer to a later change is still to come)
      setError(null);
    } catch (err) {
      failure = errorText(err);
    }
    epoch.current++;
    pending.current--;
    if (pending.current === 0) setSaving(false);
    if (failure !== null) void load();
    return failure;
  }, [load]);

  const value = useMemo<SettingsStore>(() => ({ settings: online ? settings : null, error, saving, patch }), [online, settings, error, saving, patch]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useServerSettings(): SettingsStore {
  const store = useContext(SettingsContext);
  if (!store) throw new Error('useServerSettings must be used inside <SettingsProvider>');
  return store;
}
