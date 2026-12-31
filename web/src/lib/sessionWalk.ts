// Going through the live sessions one by one (Cmd+Down and Cmd+Up on the Sessions page).
// The list sorts itself while the person is on the way: a session that finishes its turn or asks
// something moves up, one that was answered moves down. Following the list at every step could
// then go back and forth between two sessions and never reach the others. So the order is the
// list's at the first step, and it stands for as long as the steps follow each other.
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.

/** A pause longer than this ends the walk: the next step takes the order the list has by then. */
export const WALK_MS = 10_000;

export type Walk = {
  /** Session ids, in the order they are visited. */
  order: readonly string[];
  /** The session the last step opened. */
  at: string;
  /** When that was (milliseconds). */
  time: number;
};

/**
 * One step from the session on screen, wrapping at the ends. `live` holds the ids of the live
 * sessions as the list shows them; `last` is what the previous step returned. Sessions that ended
 * on the way are passed over, new ones come after the others. From anything that is not in the
 * order (an ended session, no session) a step down opens the first one and a step up the last.
 * Null when there is no other live session.
 */
export function stepSession(live: readonly string[], current: string | undefined, step: 1 | -1, last: Walk | null, now: number): Walk | null {
  const goingOn = last !== null && last.at === current && now - last.time <= WALK_MS;
  const order = goingOn ? [...last.order, ...live.filter((id) => !last.order.includes(id))] : live;
  const found = current === undefined ? -1 : order.indexOf(current);
  const from = found === -1 && step === -1 ? order.length : found;
  for (let n = 1; n <= order.length; n++) {
    const id = order[(from + step * n + order.length) % order.length];
    if (id !== undefined && id !== current && live.includes(id)) return { order, at: id, time: now };
  }
  return null;
}
