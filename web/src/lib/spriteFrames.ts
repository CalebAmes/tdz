// Which frame of a sprite animation shows at a given time. Plain arithmetic, so Node can test it.
//
// All sprites tick on ONE grid per speed: the frames of every 4-fps animation on the page change
// at the same instants (multiples of 250 ms on the page's clock), whenever each was started.
// That is what lets one timer serve them all with a handful of wake-ups a second.

export type Timing = {
  /** number of frames */
  frames: number;
  fps: number;
  /** false: play once and stay on the last frame */
  loop: boolean;
  /** the grid step the animation started on (see stepAt) */
  from: number;
};

/** The grid step a moment falls in, for animations of this speed. */
export function stepAt(nowMs: number, fps: number): number {
  return Math.floor((nowMs * fps) / 1000);
}

/** The frame to show now. Before its start (a delayed animation) it is the first frame. */
export function frameAt(nowMs: number, t: Timing): number {
  const played = Math.max(0, stepAt(nowMs, t.fps) - t.from);
  return t.loop ? played % t.frames : Math.min(played, t.frames - 1);
}

/** When the frame will next change (ms), or null when it never will (a once-animation on its last frame). */
export function nextChange(nowMs: number, t: Timing): number | null {
  const step = stepAt(nowMs, t.fps);
  if (!t.loop && step - t.from >= t.frames - 1) return null;
  return ((Math.max(step, t.from) + 1) * 1000) / t.fps;
}
