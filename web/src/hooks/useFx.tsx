// Effects switch ("calm mode"). The state lives in one attribute, <html data-fx="full|calm">,
// and all CSS effects key off it. The choice is kept in localStorage; without a stored
// choice we follow the system's reduced-motion setting.
//
// Zen mode and the quiet themes are always calm, whatever is stored, and leave what is stored alone.
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { usePlain } from './useTheme.ts';

export type FxMode = 'full' | 'calm';
const KEY = 'tdz.fx';

export function readFxMode(): FxMode {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'full' || stored === 'calm') return stored;
  } catch {
    // storage can be blocked; fall through to the system setting
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'calm' : 'full';
}

export function applyFxMode(mode: FxMode): void {
  document.documentElement.dataset['fx'] = mode;
}

type FxContextValue = { mode: FxMode; calm: boolean; setCalm: (calm: boolean) => void; toggle: () => void };
const FxContext = createContext<FxContextValue | null>(null);

export function FxProvider({ children }: { children: ReactNode }) {
  const [chosen, setMode] = useState<FxMode>(readFxMode);
  const mode = usePlain() ? 'calm' : chosen;

  useLayoutEffect(() => {
    applyFxMode(mode);
  }, [mode]);

  const setCalm = useCallback((calm: boolean) => {
    const next: FxMode = calm ? 'calm' : 'full';
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // not persisted, still applies for this visit
    }
    setMode(next);
  }, []);

  const value = useMemo<FxContextValue>(
    () => ({ mode, calm: mode === 'calm', setCalm, toggle: () => setCalm(mode !== 'calm') }),
    [mode, setCalm],
  );
  return <FxContext.Provider value={value}>{children}</FxContext.Provider>;
}

export function useFx(): FxContextValue {
  const ctx = useContext(FxContext);
  if (!ctx) throw new Error('useFx must be used inside <FxProvider>');
  return ctx;
}
