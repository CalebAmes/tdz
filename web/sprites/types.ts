// The shape of a sprite source file. The build script (scripts/build-sprites.ts) turns each
// source into one PNG sheet: a row per animation, a column per frame.

/** A pixel grid: rows of single characters, each a palette entry; '.' is transparent. */
export type Grid = string[];

/** One cel laid onto the frame: its name in `cels`, and where its top-left corner goes. */
export type Layer = [cel: string, x: number, y: number];

/**
 * A frame is either a full grid (`size` rows of `size` characters), or a stack of cels listed
 * bottom to top, the way an animator stacks sheets: the body once, and only what moves redrawn.
 */
export type Frame = Grid | Layer[];

export type Animation = {
  /** frames per second */
  fps: number;
  /** Played once and held on its last frame (an arrival), instead of looping. */
  once?: boolean;
  /** in play order; at most 8 */
  frames: Frame[];
};

export type SpriteSource = {
  name: string;
  /** frame width and height in pixels */
  size: number;
  /** one character -> "#rrggbb" or "#rrggbbaa" */
  palette: Record<string, string>;
  /** named grids of any size that frames can be built from */
  cels?: Record<string, Grid>;
  /** Every character has the same six: idle, working, waiting, dead, starting, done. */
  animations: Record<string, Animation>;
};
