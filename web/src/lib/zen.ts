// Zen mode, as rules: when it is on, and where an address leads in it.
// The state itself and the switch are in hooks/useZen.ts.
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.

/** Where it is offered: with a mouse or a trackpad. On a touch screen a stored "on" does nothing. */
export const ZEN_QUERY = '(hover: hover) and (pointer: fine)';

/** `stored`: what this device remembers ("1" is on). */
export const zenOn = (stored: string | null, offered: boolean): boolean => offered && stored === '1';

/** Its themes; the first one is shown until the person has picked. The colors of each are in styles/zen-themes.css. */
export const ZEN_THEMES = [
  { id: 'deep-sea', name: 'Deep sea' },
  { id: 'midnight', name: 'Midnight' },
  { id: 'forest', name: 'Forest' },
  { id: 'slate', name: 'Slate' },
  { id: 'night-city', name: 'Night city' },
] as const;
export type ZenTheme = (typeof ZEN_THEMES)[number]['id'];

/** The theme this device remembers; null when none was picked yet (or one that no longer exists): zen mode then asks. */
export const zenTheme = (stored: string | null): ZenTheme | null => ZEN_THEMES.find((theme) => theme.id === stored)?.id ?? null;

/**
 * In the picker: the swatch an arrow key goes to, with `columns` of them in a row, round at the ends; null for any
 * other key. Up and down keep to the column; the last row may be shorter, and then its last one is the nearest.
 */
export function nextSwatch(key: string, at: number, columns: number): number | null {
  const count = ZEN_THEMES.length;
  const rows = Math.ceil(count / columns);
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[key];
  if (step === undefined) return null;
  if (rows === 1 || key === 'ArrowRight' || key === 'ArrowLeft') return (at + step + count) % count;
  const row = (Math.floor(at / columns) + step + rows) % rows;
  return Math.min(row * columns + (at % columns), count - 1);
}

/**
 * In zen mode there are only the sessions: where an address leads instead, or null when it may
 * stay as it is. `last`: the session that was open last, if any.
 */
export function zenPlace(pathname: string, last: string | null): string | null {
  if (pathname === '/sessions' || pathname.startsWith('/sessions/')) return null;
  return last === null ? '/sessions' : '/sessions/' + last;
}

/**
 * Whether a message may pop up in zen mode: errors, and what the person has to answer to get what they just
 * asked for (a copy the browser wants a click for). News of a session, told by its light, shows in the list.
 */
export const zenToast = (toast: { tone: string; light?: string; action?: unknown }): boolean => toast.tone === 'error' || (toast.light === undefined && toast.action !== undefined);
