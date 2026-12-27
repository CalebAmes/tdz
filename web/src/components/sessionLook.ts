// How each display state is drawn: which light, which sprite animation, which card colour.
import type { Ending, SessionDisplay } from '../lib/sessionState.ts';
import type { SpriteState } from './Sprite.tsx';
import type { LightState } from './StatusLight.tsx';

/** Colour family of a session, used as a CSS modifier (scard--busy, slist__item--lost, …). */
export type SessionTone =
  | 'starting'
  | 'busy'
  | 'idle'
  | 'needs' // the agent says it needs the person: the strongest live look
  | 'turn' // the agent finished its turn: calmer, but still the person's move
  | 'waiting' // quiet for a while: only a guess, so drawn weaker than both
  | 'detached' // let go of a tmux session that runs on: not an ending, and not live here either
  | 'done'
  | 'dead'
  | 'lost'
  | 'stale';

export type SessionLook = { tone: SessionTone; light: LightState; sprite: SpriteState };

/**
 * A live session while the server cannot be reached: what it is doing right now is unknown,
 * so it must not keep showing the last thing we heard (BUSY…) as if it were current.
 */
export const STALE_LOOK: SessionLook = { tone: 'stale', light: 'offline', sprite: 'idle' };

/**
 * How long a new session's character keeps playing its arrival. The server's own "starting"
 * lasts a fraction of a second, too short to see; the arrival (under a second, then held) is
 * for the eye to find the new card.
 */
export const ARRIVAL_MS = 2500;

/**
 * Is this change of a session's colour worth a wipe across its card? Not the everyday flicker
 * between busy and idle, and not the guess that a quiet session may be waiting: only what the
 * person should catch out of the corner of an eye — it says it needs you, its turn is over, it
 * has ended, or it is moving again after you answered it.
 */
export function worthWipe(prev: SessionTone, next: SessionTone): boolean {
  return next === 'needs' || next === 'turn' || next === 'dead' || next === 'done' || next === 'lost' || prev === 'needs';
}

/** How long a session that was deleted stays on screen to leave (the ink-out in effects.css). */
export const LEAVE_MS = 320;

/**
 * `ageMs` is how long ago the session was created, when known: a live session younger than
 * ARRIVAL_MS still shows its character arriving, whatever it is already doing.
 */
export function lookOf(display: SessionDisplay, ageMs = Infinity): SessionLook {
  const look = steadyLook(display);
  return display.alive && ageMs < ARRIVAL_MS ? { ...look, sprite: 'starting' } : look;
}

function steadyLook(display: SessionDisplay): SessionLook {
  switch (display.state) {
    case 'starting':
      return { tone: 'starting', light: 'idle', sprite: 'starting' };
    case 'busy':
      return { tone: 'busy', light: 'busy', sprite: 'working' };
    case 'idle':
      return { tone: 'idle', light: 'idle', sprite: 'idle' };
    case 'needs-you':
      return { tone: 'needs', light: 'waiting', sprite: 'waiting' };
    case 'your-turn':
      return { tone: 'turn', light: 'turn', sprite: 'done' };
    // only a guess from the silence: the character stays as it was, the light is an outline
    case 'waiting':
      return { tone: 'waiting', light: 'quiet', sprite: 'idle' };
    // nothing went wrong and nothing stopped: the idle colours, the character standing by
    case 'detached':
      return { tone: 'detached', light: 'idle', sprite: 'idle' };
    case 'dead':
      return endingLook(display.ending ?? 'failed');
    case 'lost':
      return { tone: 'lost', light: 'dead', sprite: 'dead' };
  }
}

/**
 * How an ended session is drawn. Red is kept for what went wrong by itself: a session that
 * finished, or that stopped because it was asked to, is grey with its character at rest. One
 * that had to be killed keeps the grey card (it was meant) but shows the red mark and the
 * character down, because it did not go quietly.
 */
export function endingLook(ending: Ending): SessionLook {
  switch (ending) {
    case 'done':
    case 'stopped':
      return { tone: 'done', light: 'offline', sprite: 'done' };
    case 'killed':
      return { tone: 'done', light: 'dead', sprite: 'dead' };
    case 'failed':
      return { tone: 'dead', light: 'dead', sprite: 'dead' };
  }
}
