// One small lamp on a rooftop per running session: the city shows what is happening in the app.
// A lamp comes on (with a flicker) when a session starts, takes the colour of its state, and
// flickers out when the session ends. Plain data and functions here; NightCity.ts draws them.

/** What a lamp can say: the session is working, sitting idle, asking for its person ("waiting": it blinks), or done with its turn. */
export type SignalTone = 'busy' | 'idle' | 'waiting' | 'turn';
export type CitySignal = { id: string; tone: SignalTone };

export type Lamp = {
  id: string;
  tone: SignalTone;
  /** when it was switched on, changed colour or moved to another roof (ms): it flickers for a moment after */
  since: number;
  /** when its session ended (ms), or null: it flickers out, then is dropped */
  goneAt: number | null;
  /** the building it stands on, or null while it has none */
  home: number | null;
};

/** How long a lamp flickers when it comes on, changes or goes out. */
export const FLICKER_MS = 600;
const FLICKER_STEP_MS = 100;
/** "Waiting" blinks slowly, like the amber state light: on for this long, off for as long. */
const WAIT_BLINK_MS = 900;

/** Brings the lamps in step with the sessions, in place. `now` is on the clock the city draws by. */
export function syncLamps(lamps: Map<string, Lamp>, signals: readonly CitySignal[], now: number): void {
  const wanted = new Map(signals.map((s) => [s.id, s.tone]));
  for (const [id, lamp] of lamps) {
    const tone = wanted.get(id);
    if (tone === undefined) {
      if (lamp.goneAt === null) lamp.goneAt = now;
      else if (now - lamp.goneAt >= FLICKER_MS) lamps.delete(id);
      continue;
    }
    if (lamp.goneAt !== null || lamp.tone !== tone) {
      lamp.goneAt = null;
      lamp.tone = tone;
      lamp.since = now;
    }
  }
  for (const [id, tone] of wanted) {
    if (!lamps.has(id)) lamps.set(id, { id, tone, since: now, goneAt: null, home: null });
  }
}

/**
 * Is the lamp lit at time t? In a still frame (`live` false: calm mode) every lamp that is not
 * on its way out is simply on.
 */
export function lampLit(lamp: Lamp, t: number, live: boolean): boolean {
  if (lamp.goneAt !== null) return live && t - lamp.goneAt < FLICKER_MS && Math.floor((t - lamp.goneAt) / FLICKER_STEP_MS) % 2 === 1;
  if (!live) return true;
  if (t - lamp.since < FLICKER_MS) return Math.floor((t - lamp.since) / FLICKER_STEP_MS) % 2 === 0;
  if (lamp.tone === 'waiting') return Math.floor(t / WAIT_BLINK_MS) % 2 === 0;
  return true;
}

/** A roof a lamp could stand on: the building, where its middle is on screen (CSS px), how tall it is. */
export type Roof = { id: number; x: number; h: number };

/**
 * The roof for a lamp: the tallest free one between `from` and `to` (CSS px across the
 * window), else the tallest free one anywhere in sight, else none.
 */
export function chooseRoof(roofs: readonly Roof[], taken: ReadonlySet<number>, from: number, to: number): number | null {
  let inRange: Roof | null = null;
  let anywhere: Roof | null = null;
  for (const roof of roofs) {
    if (taken.has(roof.id)) continue;
    if (!anywhere || roof.h > anywhere.h) anywhere = roof;
    if (roof.x >= from && roof.x < to && (!inRange || roof.h > inRange.h)) inRange = roof;
  }
  return (inRange ?? anywhere)?.id ?? null;
}
