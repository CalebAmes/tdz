// Where on screen the thing was that opened a terminal (a session's card or row), so the
// terminal can unfold from there. One value, written on the press and read once by the view
// that appears right after; a stale one is ignored.

export type Box = { top: number; left: number; right: number; bottom: number };

const FRESH_MS = 1500;
let origin: { box: Box; at: number } | null = null;

/** Call on the press that navigates to a session. */
export function rememberOrigin(box: Box, now: number = performance.now()): void {
  origin = { box: { top: box.top, left: box.left, right: box.right, bottom: box.bottom }, at: now };
}

/** The origin of the navigation that just happened, or null. Reading it uses it up. */
export function takeOrigin(now: number = performance.now()): Box | null {
  const found = origin;
  origin = null;
  return found && now - found.at <= FRESH_MS ? found.box : null;
}

/**
 * How far each edge of `view` has to be cut in to leave just the part of it nearest to
 * `from` (CSS inset() order: top, right, bottom, left). An origin outside the view gives a
 * sliver on the edge facing it.
 */
export function insetFrom(view: Box, from: Box): [number, number, number, number] {
  const width = view.right - view.left;
  const height = view.bottom - view.top;
  const clamp = (n: number, max: number) => Math.min(Math.max(0, n), max);
  const top = clamp(from.top - view.top, height);
  const left = clamp(from.left - view.left, width);
  const bottom = clamp(view.bottom - from.bottom, height - top);
  const right = clamp(view.right - from.right, width - left);
  return [top, right, bottom, left];
}
