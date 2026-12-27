import { useMemo } from 'react';
import type { CitySignal, SignalTone } from '../components/city/lamps.ts';
import { deriveDisplay } from '../lib/sessionState.ts';
import type { DisplayState } from '../lib/sessionState.ts';
import { useSessions } from '../stores/sessions.tsx';
import { useNow } from './useNow.ts';

/** The city is far away: its lamps need not follow a session to the second. */
const REFRESH_MS = 2000;

/** A quiet session is only guessed to be waiting: its lamp stays as plain as an idle one's. */
const LAMP_OF: Partial<Record<DisplayState, SignalTone>> = { busy: 'busy', 'needs-you': 'waiting', 'your-turn': 'turn' };

/**
 * What the city's rooftop lamps should show: one signal per running session, in the colour of
 * its state. Nothing while the server is out of reach (nobody can vouch for the states then).
 * The array keeps its identity until something in it really changes.
 */
export function useCitySignals(): readonly CitySignal[] {
  const { sessions, link } = useSessions();
  const now = useNow(REFRESH_MS);
  const signals: CitySignal[] = [];
  if (link !== 'offline') {
    for (const session of sessions) {
      const display = deriveDisplay(session, now);
      if (!display.alive) continue;
      signals.push({ id: session.id, tone: LAMP_OF[display.state] ?? 'idle' });
    }
  }
  const key = signals.map((s) => s.id + ':' + s.tone).join(' ');
  // the key is the content: the same sessions in the same states give back the same array
  return useMemo(() => signals, [key]);
}
