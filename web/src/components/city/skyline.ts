// The shape of the city: buildings, their windows, beacons and signs, as plain data.
// No drawing here (see NightCity.ts). The skyline is cut into chunks of CHUNK px; each chunk
// is generated from its own seed, so the city goes on for ever without ever repeating and any
// stretch of it can be drawn again exactly as it was.
import { between, hash, intBetween, pick, rng } from './random.ts';

/** Width of one generated stretch of skyline, in CSS px. */
export const CHUNK = 256;

/** Colour of a lit window: warm sodium, bone, cold fluorescent, pink (0 = dark). */
export type WindowColour = 1 | 2 | 3 | 4;

export type Roof = 'flat' | 'setback' | 'antenna' | 'spire' | 'slant' | 'tank' | 'crane';

/** A grid of windows on a building face. Positions are relative to the building's left edge and its base. */
export type WindowGrid = {
  x: number;
  /** height of the bottom row's lower edge above the base */
  y: number;
  cols: number;
  rows: number;
  pitchX: number;
  pitchY: number;
  /** size of one window */
  w: number;
  h: number;
  /** per window, row by row from the bottom: 0 = dark, else a WindowColour */
  lit: Uint8Array;
};

export type Building = {
  /** left edge, relative to the chunk */
  x: number;
  w: number;
  /** height of the main block above the layer's base */
  h: number;
  roof: Roof;
  /** extra blocks stacked on the roof (setbacks, a tank, a crane's mast), relative to the building */
  blocks: { x: number; y: number; w: number; h: number }[];
  /** a thin mast on the roof: x relative to the building, from y up to y + h */
  mast: { x: number; y: number; h: number } | null;
  windows: WindowGrid | null;
  /** aircraft-warning lights, relative to the building and its base */
  beacons: { x: number; y: number }[];
  /** a vertical sign hung on the building: a strip of blocks that read as distant characters */
  sign: { x: number; y: number; w: number; h: number; colour: WindowColour; glyphs: number } | null;
};

export type LayerSpec = {
  /** 0 = farthest */
  depth: number;
  minW: number;
  maxW: number;
  /** tallest ordinary building, as a fraction of the skyline's height */
  maxH: number;
  /** chance of a gap before a building */
  gap: number;
  window: { w: number; h: number; pitchX: number; pitchY: number };
  /** most windows a building may have lit, as a fraction */
  maxLit: number;
  /** can this layer have signs, cranes and water tanks (the detail only near buildings show) */
  details: boolean;
};

export const LAYERS: readonly LayerSpec[] = [
  { depth: 0, minW: 10, maxW: 30, maxH: 0.5, gap: 0.08, window: { w: 1, h: 1, pitchX: 3, pitchY: 4 }, maxLit: 0.22, details: false },
  { depth: 1, minW: 14, maxW: 38, maxH: 0.6, gap: 0.12, window: { w: 1, h: 2, pitchX: 4, pitchY: 5 }, maxLit: 0.28, details: false },
  { depth: 2, minW: 18, maxW: 50, maxH: 0.72, gap: 0.16, window: { w: 2, h: 2, pitchX: 5, pitchY: 6 }, maxLit: 0.34, details: true },
  { depth: 3, minW: 26, maxW: 72, maxH: 0.84, gap: 0.22, window: { w: 2, h: 3, pitchX: 6, pitchY: 8 }, maxLit: 0.4, details: true },
];

const ROOFS: readonly (readonly [Roof, number])[] = [
  ['flat', 34],
  ['setback', 22],
  ['antenna', 15],
  ['slant', 10],
  ['spire', 6],
  ['tank', 9],
  ['crane', 3],
];

const COLOUR_WEIGHTS: readonly (readonly [WindowColour, number])[] = [
  [1, 58], // warm
  [2, 26], // bone
  [3, 11], // cold
  [4, 5], // pink
];

/**
 * The buildings of one chunk of one layer. `height` is how tall the skyline may stand, in CSS
 * px (building heights are fractions of it; widths shrink a little when it is small); `seed`
 * picks the city.
 */
export function buildChunk(layer: LayerSpec, index: number, height: number, seed: number): Building[] {
  const r = rng(hash(seed, layer.depth, index));
  const scale = Math.min(1, Math.max(0.7, height / 380));
  const maxH = layer.maxH * height;
  const out: Building[] = [];
  let x = 0;
  while (x < CHUNK) {
    if (r() < layer.gap) x += Math.round(between(r, 2, 14) * scale);
    let w = Math.round(between(r, layer.minW, layer.maxW) * scale);
    if (x + w > CHUNK) w = CHUNK - x; // buildings never cross a chunk edge
    if (w < 6) break;
    out.push(building(r, layer, x, w, maxH));
    x += w;
  }
  return out;
}

function building(r: () => number, layer: LayerSpec, x: number, w: number, maxH: number): Building {
  // mostly low, a few tall, now and then a tower well above the rest
  const tower = r() < 0.06;
  const h = Math.round(tower ? maxH * between(r, 0.82, 1.05) : maxH * (0.16 + 0.7 * r() ** 2.2));
  let roof = pick(r, ROOFS);
  if (!layer.details && (roof === 'tank' || roof === 'crane')) roof = 'flat';
  if (roof === 'crane' && h < maxH * 0.55) roof = 'antenna';

  const b: Building = { x, w, h, roof, blocks: [], mast: null, windows: null, beacons: [], sign: null };
  let top = h; // highest point so far, for the beacons

  switch (roof) {
    case 'setback': {
      // one or two narrower blocks on top, each centred-ish
      let bw = w;
      let by = h;
      const tiers = intBetween(r, 1, 2);
      for (let i = 0; i < tiers && bw > 10; i++) {
        const nw = Math.round(bw * between(r, 0.5, 0.78));
        const nx = Math.round((w - nw) * between(r, 0.3, 0.7));
        const nh = Math.round(h * between(r, 0.08, 0.18));
        b.blocks.push({ x: nx, y: by, w: nw, h: nh });
        bw = nw;
        by += nh;
      }
      top = by;
      break;
    }
    case 'antenna':
    case 'crane': {
      const mh = Math.round(h * between(r, 0.12, 0.3) + 6);
      b.mast = { x: Math.round(w * between(r, 0.25, 0.75)), y: h, h: mh };
      top = h + mh;
      if (roof === 'crane') {
        // a jib across the roof: a thin block at the mast's top
        const jib = Math.round(w * between(r, 0.8, 1.4));
        b.blocks.push({ x: b.mast.x - Math.round(jib * 0.3), y: h + mh - 2, w: jib, h: 2 });
      }
      break;
    }
    case 'spire': {
      const sh = Math.round(h * between(r, 0.15, 0.3));
      // drawn as a stack of narrowing blocks: a stepped spire reads well in flat colour
      const steps = 4;
      for (let i = 0; i < steps; i++) {
        const sw = Math.max(2, Math.round((w * 0.6 * (steps - i)) / steps));
        b.blocks.push({ x: Math.round((w - sw) / 2), y: h + (sh * i) / steps, w: sw, h: Math.ceil(sh / steps) });
      }
      top = h + sh;
      break;
    }
    case 'slant':
      // drawn by the painter as a triangle on top; stored as its height in a block of zero width
      b.blocks.push({ x: 0, y: h, w: 0, h: Math.round(Math.min(w * 0.5, h * 0.2)) });
      break;
    case 'tank': {
      const tw = Math.min(10, Math.round(w * 0.3));
      b.blocks.push({ x: Math.round(between(r, 0.1, 0.6) * (w - tw)), y: h + 3, w: tw, h: Math.round(tw * 0.8) });
      break;
    }
    case 'flat':
      break;
  }

  b.windows = windows(r, layer, w, h);

  // warning lights on whatever stands out: the top of the mast, else the roof corners
  if (h > maxH * 0.62 || top > maxH * 0.8) {
    if (b.mast) b.beacons.push({ x: b.mast.x, y: b.mast.y + b.mast.h });
    else if (b.blocks.length && roof !== 'slant') {
      const t = b.blocks[b.blocks.length - 1] as { x: number; y: number; w: number; h: number };
      b.beacons.push({ x: t.x + Math.floor(t.w / 2), y: t.y + t.h });
    } else {
      b.beacons.push({ x: 1, y: h });
      if (w > 20) b.beacons.push({ x: w - 2, y: h });
    }
  }

  if (layer.details && w > 22 && r() < 0.1) {
    const sw = layer.depth === 3 ? 4 : 3;
    const sh = Math.round(Math.min(h * 0.5, between(r, 16, 40)));
    b.sign = {
      x: r() < 0.5 ? 0 : w - sw,
      y: Math.round(h * between(r, 0.35, 0.75) - sh),
      w: sw,
      h: sh,
      colour: r() < 0.7 ? 4 : 1,
      glyphs: Math.max(2, Math.floor(sh / (sw + 3))),
    };
  }
  return b;
}

function windows(r: () => number, layer: LayerSpec, w: number, h: number): WindowGrid | null {
  const { pitchX, pitchY } = layer.window;
  const marginX = Math.max(2, Math.round(pitchX * 0.8));
  const cols = Math.floor((w - 2 * marginX + (pitchX - layer.window.w)) / pitchX);
  const rows = Math.floor((h - pitchY * 1.5) / pitchY);
  if (cols < 1 || rows < 2) return null;
  const x = Math.round((w - (cols * pitchX - (pitchX - layer.window.w))) / 2);
  const lit = new Uint8Array(cols * rows);
  // Offices light up by floor, flats by column, the rest at random; some buildings are dark.
  const style = pick(r, [
    ['scatter', 5],
    ['floors', 3],
    ['columns', 1],
    ['dark', 1.2],
  ] as const);
  const chance = style === 'dark' ? 0.02 : between(r, 0.04, layer.maxLit);
  const main = pick(r, COLOUR_WEIGHTS);
  const rowChance = Array.from({ length: rows }, () => (style === 'floors' ? (r() < 0.35 ? chance * 2.4 : chance * 0.2) : chance));
  const colChance = Array.from({ length: cols }, () => (style === 'columns' ? (r() < 0.3 ? chance * 2.6 : chance * 0.2) : 1));
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const p = style === 'columns' ? (colChance[col] as number) : (rowChance[row] as number);
      if (r() < p) lit[row * cols + col] = r() < 0.9 ? main : pick(r, COLOUR_WEIGHTS);
    }
  }
  return { x, y: Math.round(pitchY * 0.8), cols, rows, pitchX, pitchY, w: layer.window.w, h: layer.window.h, lit };
}
