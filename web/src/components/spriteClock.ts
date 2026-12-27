// One clock for every sprite on the page.
//
// A CSS animation, even a stepped one, makes the browser run its whole frame pipeline sixty
// times a second for as long as it plays; a dashboard of sprites left open did that all day
// (about 1% of a phone-sized main thread per sprite, measured). Here a single timer wakes only
// when some sprite's frame really changes (a few times a second), sets one CSS variable on
// the sprites concerned (--sprite-frame, read by Sprite.css) and sleeps again. Sprites out of
// sight are skipped, and nothing runs while the tab is hidden.
import { frameAt, nextChange, stepAt } from '../lib/spriteFrames.ts';
import type { Timing } from '../lib/spriteFrames.ts';

type Entry = { timing: Timing; frame: number; inSight: boolean };

const entries = new Map<HTMLElement, Entry>();
let timer = 0;

function show(el: HTMLElement, entry: Entry, now: number): void {
  const frame = frameAt(now, entry.timing);
  if (frame === entry.frame) return;
  entry.frame = frame;
  el.style.setProperty('--sprite-frame', String(frame));
}

/** Brings every sprite in sight up to date and sleeps until the next frame change among them. */
function tick(): void {
  window.clearTimeout(timer);
  timer = 0;
  if (document.hidden) return; // woken again by visibilitychange
  const now = performance.now();
  let next = Infinity;
  for (const [el, entry] of entries) {
    if (!entry.inSight) continue;
    show(el, entry, now);
    next = Math.min(next, nextChange(now, entry.timing) ?? Infinity);
  }
  if (next < Infinity) timer = window.setTimeout(tick, Math.max(1, next - now));
}

// Created on first use: this module is also loaded where there is no window (tests of its importers).
let sight: IntersectionObserver | null = null;
function watch(): IntersectionObserver {
  if (sight) return sight;
  document.addEventListener('visibilitychange', tick);
  sight = new IntersectionObserver((changes) => {
    for (const change of changes) {
      const entry = entries.get(change.target as HTMLElement);
      if (entry) entry.inSight = change.isIntersecting;
    }
    tick();
  });
  return sight;
}

export type SpriteAnimation = { frames: number; fps: number; loop: boolean; /** start this much later (ms), waiting on the first frame */ delayMs?: number };

/** Animates a sprite element from its first frame on. Returns the function that stops it and puts the first frame back. */
export function animateSprite(el: HTMLElement, { frames, fps, loop, delayMs = 0 }: SpriteAnimation): () => void {
  const now = performance.now();
  const entry: Entry = { timing: { frames, fps, loop, from: stepAt(now + delayMs, fps) }, frame: -1, inSight: true };
  entries.set(el, entry);
  show(el, entry, now);
  watch().observe(el);
  tick();
  return () => {
    entries.delete(el);
    sight?.unobserve(el);
    el.style.removeProperty('--sprite-frame');
  };
}
