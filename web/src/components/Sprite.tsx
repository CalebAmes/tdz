import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { usePlain } from '../hooks/useTheme.ts';
import { sprites } from '../sprites.gen.ts';
import { animateSprite } from './spriteClock.ts';
import '../sprites.gen.css';
import './Sprite.css';

/** A character of the cast: one sheet in sprites.gen.css (see characters.ts for who is who). */
export type SpriteName = keyof typeof sprites;
/** Every character has the same six animations. */
export type SpriteState = 'idle' | 'working' | 'waiting' | 'dead' | 'starting' | 'done';

export type SpriteProps = {
  /** who; the house cat when not given */
  character?: SpriteName;
  state: SpriteState;
  /** whole-number zoom: 1 = one sprite pixel per CSS pixel */
  scale?: number;
  /** hold still: on the first frame (an arrival: on its last) */
  paused?: boolean;
  /** start the animation this much later (ms), standing on its first frame until then */
  delayMs?: number;
  /** text for screen readers; without it the sprite is decorative */
  label?: string;
  className?: string;
};

/**
 * A pixel-art character from its generated sprite sheet. The element shows one frame of the
 * sheet; which one is the shared sprite clock's business (spriteClock.ts), not a CSS animation's.
 * The sheets come with the stylesheet (sprites.gen.css), so a character never waits for, or
 * loses, a file of its own. Zen mode and the quiet themes have no characters at all.
 */
export function Sprite({ character = 'zoneko', state, scale = 3, paused = false, delayMs = 0, label, className }: SpriteProps) {
  const sheet = sprites[character];
  const { row, frames, fps, loop } = sheet.animations[state];
  const ref = useRef<HTMLSpanElement>(null);
  const plain = usePlain();

  // Before the browser paints: a new animation must not show one frame of the old one's count.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || paused) return;
    return animateSprite(el, { frames, fps, loop, delayMs });
  }, [character, state, frames, fps, loop, paused, delayMs, plain]);

  if (plain) return null;
  const style = {
    '--sprite-size': sheet.size,
    '--sprite-scale': Math.max(1, Math.round(scale)),
    '--sprite-cols': sheet.cols,
    '--sprite-rows': sheet.rows,
    '--sprite-row': row,
    // held still: a loop on its first frame, an arrival on its last (the character arrived)
    '--sprite-frame': paused && !loop ? frames - 1 : undefined,
  } as CSSProperties;
  return (
    <span
      ref={ref}
      className={['sprite', 'sprite-sheet--' + character, 'sprite--' + state, className ?? ''].filter(Boolean).join(' ')}
      style={style}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
