// Zen mode, as rules: when it is on, where an address leads in it, and how its words are set.
// The state itself and the switch are in hooks/useZen.ts.
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.

/** Where it is offered: with a mouse or a trackpad. On a touch screen a stored "on" does nothing. */
export const ZEN_QUERY = '(hover: hover) and (pointer: fine)';

/** `stored`: what this device remembers ("1" is on). */
export const zenOn = (stored: string | null, offered: boolean): boolean => offered && stored === '1';

/**
 * In zen mode there are only the sessions: where an address leads instead, or null when it may
 * stay as it is. `last`: the session that was open last, if any.
 */
export function zenPlace(pathname: string, last: string | null): string | null {
  if (pathname === '/sessions' || pathname.startsWith('/sessions/')) return null;
  return last === null ? '/sessions' : '/sessions/' + last;
}

/** "NEEDS YOU 2m" -> "Needs you 2m". What is written small keeps its case, and so do the names of signals. */
export function plainWords(text: string): string {
  const small = text.replace(/\b[A-Z]{2,}\b/g, (word) => (word.startsWith('SIG') ? word : word.toLowerCase()));
  return small.charAt(0).toUpperCase() + small.slice(1);
}

/**
 * Whether a message may pop up in zen mode: errors, and what the person has to answer to get what they just
 * asked for (a copy the browser wants a click for). News of a session, told by its light, shows in the list.
 */
export const zenToast = (toast: { tone: string; light?: string; action?: unknown }): boolean => toast.tone === 'error' || (toast.light === undefined && toast.action !== undefined);
