import { useCallback, useState } from 'react';

/** Which input bars show under the terminal. Remembered per device class, with different defaults. */
export type DockPrefs = { keys: boolean; compose: boolean };

const KEY = 'tdz.dock';
/** Phones need both; a desktop has a keyboard and keeps the terminal as big as it can. */
const DEFAULTS: Record<'desktop' | 'phone', DockPrefs> = {
  desktop: { keys: false, compose: false },
  phone: { keys: true, compose: true },
};

type Stored = Partial<Record<'desktop' | 'phone', Partial<DockPrefs>>>;

function read(): Stored {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return typeof value === 'object' && value !== null ? (value as Stored) : {};
  } catch {
    return {};
  }
}

/** The bars shown on this kind of screen (for code outside React, e.g. the size estimate). */
export function prefsFor(kind: 'desktop' | 'phone'): DockPrefs {
  const stored = read()[kind] ?? {};
  const defaults = DEFAULTS[kind];
  return {
    keys: typeof stored.keys === 'boolean' ? stored.keys : defaults.keys,
    compose: typeof stored.compose === 'boolean' ? stored.compose : defaults.compose,
  };
}

export function useDockPrefs(desktop: boolean): DockPrefs & { toggle: (bar: keyof DockPrefs) => void } {
  const kind = desktop ? 'desktop' : 'phone';
  const [all, setAll] = useState(() => ({ desktop: prefsFor('desktop'), phone: prefsFor('phone') }));
  const toggle = useCallback(
    (bar: keyof DockPrefs) => {
      const next = { ...all[kind], [bar]: !all[kind][bar] };
      setAll({ ...all, [kind]: next });
      try {
        localStorage.setItem(KEY, JSON.stringify({ ...read(), [kind]: next }));
      } catch {
        // applies now, not remembered
      }
    },
    [all, kind],
  );
  return { ...all[kind], toggle };
}
