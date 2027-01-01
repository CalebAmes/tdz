// Renders the text-grid sprites in ../sprites into real PNG files. Zero dependencies.
//   node scripts/build-sprites.ts
// Outputs (none of them edited by hand):
//   src/sprites.gen.css           the sheets themselves, inlined: one rule per character. A sheet
//                                 is about 2 KB, and as part of the stylesheet it is there with
//                                 the first paint and stays when the server cannot be reached
//                                 (a file fetched per character went blank offline).
//   src/sprites.gen.ts            manifest used by the <Sprite> component: rows, frames, speeds
//   sprites/sheets/<name>.png     the same sheets as files, for looking at; the app does not load them
//   public/icons/icon-180.png (apple-touch-icon), icon-192.png, icon-512.png, icon-512-maskable.png (the web
//   manifest's: the maskable one keeps the mascot inside the circle a launcher may cut), badge-96.png (the
//   mascot's silhouette in white, for the status bar beside a notification), favicon.png, public/favicon.ico:
//   the icons of the theme "original"; public/icons/<theme>/ has the same files for each of the others (shared/themes.ts)
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { akari } from '../sprites/akari.ts';
import { kasa } from '../sprites/kasa.ts';
import { maimai } from '../sprites/maimai.ts';
import { neji } from '../sprites/neji.ts';
import { zoneko } from '../sprites/zoneko.ts';
import { iconFolder, themeOf } from '../../shared/themes.ts';
import type { ThemeId } from '../../shared/themes.ts';
import type { Animation, Frame, Grid, SpriteSource } from '../sprites/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES: SpriteSource[] = [zoneko, kasa, neji, akari, maimai];
const MAX_FRAMES = 8;
/** What the app asks of every character (Sprite.tsx); a source may not leave one out. */
const REQUIRED = ['idle', 'working', 'waiting', 'dead', 'starting', 'done'];

type RGBA = [number, number, number, number];
type Image = { width: number; height: number; data: Uint8Array };

// ---------- tiny PNG encoder (8-bit RGBA, no interlace)
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
function encodePng(img: Image): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

// ---------- drawing helpers
function newImage(width: number, height: number, fill?: RGBA): Image {
  const data = new Uint8Array(width * height * 4);
  const img = { width, height, data };
  if (fill) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPixel(img, x, y, fill);
  return img;
}
function setPixel(img: Image, x: number, y: number, c: RGBA): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  img.data.set(c, (y * img.width + x) * 4);
}
/** alpha-blend c over whatever is at x,y */
function blendPixel(img: Image, x: number, y: number, c: RGBA): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  const a = c[3] / 255;
  const ba = (img.data[i + 3] as number) / 255;
  const oa = a + ba * (1 - a);
  if (oa === 0) return;
  for (let k = 0; k < 3; k++) {
    img.data[i + k] = Math.round(((c[k] as number) * a + (img.data[i + k] as number) * ba * (1 - a)) / oa);
  }
  img.data[i + 3] = Math.round(oa * 255);
}
function parseColour(hex: string): RGBA {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
  if (!m) throw new Error('bad colour ' + hex + ' (want #rrggbb or #rrggbbaa)');
  const n = parseInt(m[1] as string, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, m[2] ? parseInt(m[2], 16) : 255];
}
/** Paints a grid with its top-left corner at ox, oy; each sprite pixel becomes scale x scale. */
function drawGrid(img: Image, src: SpriteSource, grid: Grid, ox: number, oy: number, scale: number): void {
  grid.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === '.') return;
      const c = parseColour(src.palette[ch] as string);
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) blendPixel(img, ox + x * scale + dx, oy + y * scale + dy, c);
    });
  });
}
const isGrid = (frame: Frame): frame is Grid => typeof frame[0] === 'string';
/** A frame is a full grid, or cels stacked bottom to top (sprites/types.ts). */
function drawFrame(img: Image, src: SpriteSource, frame: Frame, ox: number, oy: number, scale: number): void {
  if (isGrid(frame)) return drawGrid(img, src, frame, ox, oy, scale);
  for (const [cel, x, y] of frame) drawGrid(img, src, (src.cels ?? {})[cel] as Grid, ox + x * scale, oy + y * scale, scale);
}

function checkGrid(src: SpriteSource, grid: Grid, where: string): void {
  const width = (grid[0] ?? '').length;
  grid.forEach((row, y) => {
    if (row.length !== width) throw new Error(where + ' row ' + (y + 1) + ': is ' + row.length + ' wide, the first row is ' + width);
    for (const ch of row) if (ch !== '.' && !(ch in src.palette)) throw new Error(where + ' row ' + (y + 1) + ': "' + ch + '" is not in the palette');
  });
}
function validate(src: SpriteSource): void {
  for (const [name, cel] of Object.entries(src.cels ?? {})) checkGrid(src, cel, src.name + ' cel "' + name + '"');
  // a cel no frame uses is a leftover: say so, so the source stays the drawing and nothing else
  const used = new Set(Object.values(src.animations).flatMap((a) => a.frames.flatMap((frame) => (isGrid(frame) ? [] : frame.map(([name]) => name)))));
  for (const name of Object.keys(src.cels ?? {})) if (!used.has(name)) throw new Error(src.name + ': cel "' + name + '" is not used by any frame');
  for (const need of REQUIRED) if (!(need in src.animations)) throw new Error(src.name + ': has no "' + need + '" animation');
  for (const [anim, a] of Object.entries(src.animations)) {
    if (a.frames.length < 1 || a.frames.length > MAX_FRAMES) throw new Error(src.name + '.' + anim + ': needs 1-' + MAX_FRAMES + ' frames');
    a.frames.forEach((frame, f) => {
      const where = src.name + '.' + anim + ' frame ' + (f + 1);
      if (isGrid(frame)) {
        checkGrid(src, frame, where);
        if (frame.length !== src.size || (frame[0] as string).length !== src.size) throw new Error(where + ': must be ' + src.size + ' rows of ' + src.size);
        return;
      }
      for (const [name, x, y] of frame) {
        const cel = (src.cels ?? {})[name];
        if (!cel) throw new Error(where + ': there is no cel "' + name + '"');
        // a cel may hang over the frame's edge with its transparent part only: a cut-off pixel is a drawing mistake
        cel.forEach((row, cy) => {
          [...row].forEach((ch, cx) => {
            const out = x + cx < 0 || y + cy < 0 || x + cx >= src.size || y + cy >= src.size;
            if (ch !== '.' && out) throw new Error(where + ': cel "' + name + '" at ' + x + ',' + y + ' sticks out of the frame');
          });
        });
      }
    });
  }
}

// ---------- sheets + manifest
const manifest: Record<string, unknown> = {};
const sheetRules: string[] = [];
mkdirSync(join(root, 'sprites/sheets'), { recursive: true });
for (const src of SOURCES) {
  validate(src);
  const names = Object.keys(src.animations);
  const cols = Math.max(...names.map((n) => (src.animations[n] as Animation).frames.length));
  const sheet = newImage(cols * src.size, names.length * src.size);
  const animations: Record<string, { row: number; frames: number; fps: number; loop: boolean }> = {};
  names.forEach((n, row) => {
    const a = src.animations[n] as Animation;
    a.frames.forEach((frame, col) => drawFrame(sheet, src, frame, col * src.size, row * src.size, 1));
    animations[n] = { row, frames: a.frames.length, fps: a.fps, loop: !a.once };
  });
  const png = encodePng(sheet);
  writeFileSync(join(root, 'sprites/sheets', src.name + '.png'), png);
  sheetRules.push('.sprite-sheet--' + src.name + ' {\n  background-image: url(data:image/png;base64,' + png.toString('base64') + ');\n}\n');
  manifest[src.name] = { size: src.size, cols, rows: names.length, animations };
  console.log('sprite ' + src.name + ': ' + sheet.width + 'x' + sheet.height + ', ' + names.map((n) => n + '=' + (animations[n] as { frames: number }).frames).join(' '));
}
writeFileSync(
  join(root, 'src/sprites.gen.css'),
  '/* GENERATED by scripts/build-sprites.ts from sprites/*.ts — do not edit by hand.\n' +
    '   One sheet per character (a row per animation, a column per frame); Sprite.css shows one frame of it. */\n' +
    sheetRules.join(''),
);
writeFileSync(
  join(root, 'src/sprites.gen.ts'),
  '// GENERATED by scripts/build-sprites.ts from sprites/*.ts — do not edit by hand.\n' +
    'export const sprites = ' + JSON.stringify(manifest, null, 2) + ' as const;\n',
);

// ---------- icons: the mascot on an ink tile, in front of a low moon and a strip of skyline
// (the same colours as the app's background: --bg-0, --city-moon, --red, --city-layer-1)
const INK: RGBA = [12, 10, 9, 255];
const MOON: RGBA = [231, 207, 191, 255];
const PLATE: RGBA = [255, 74, 61, 150];
const SKYLINE: RGBA = [51, 25, 29, 255];
/** building heights along the bottom of the tile, as fractions of its size; widths are equal */
const ROOFS = [0.22, 0.34, 0.27, 0.45, 0.3, 0.38, 0.24, 0.52, 0.33, 0.26, 0.4, 0.29];

function disc(img: Image, cx: number, cy: number, r: number, c: RGBA): void {
  for (let y = Math.floor(cy - r); y <= cy + r; y++) {
    for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) blendPixel(img, x, y, c);
  }
}

/** The mascot's outline filled white on nothing: what a phone's status bar shows beside a notification (it keeps only the shape). */
function badge(px: number, scale: number): Image {
  const white: SpriteSource = { ...zoneko, palette: Object.fromEntries(Object.keys(zoneko.palette).map((ch) => [ch, '#ffffff'])) };
  const img = newImage(px, px);
  const off = Math.floor((px - zoneko.size * scale) / 2);
  drawFrame(img, white, (zoneko.animations['idle'] as Animation).frames[0] as Frame, off, off, scale);
  return img;
}

function icon(px: number, scale: number, tile: boolean): Image {
  const img = newImage(px, px, tile ? INK : undefined);
  if (tile) {
    const r = px * 0.26;
    const [cx, cy] = [px * 0.66, px * 0.36];
    disc(img, cx + px / 70, cy + px / 110, r, PLATE); // the red plate, printed a little off
    disc(img, cx, cy, r, MOON);
    const w = px / ROOFS.length;
    ROOFS.forEach((h, i) => {
      for (let y = Math.round(px * (1 - h)); y < px; y++) for (let x = Math.round(i * w); x < Math.round((i + 1) * w) - 1; x++) setPixel(img, x, y, SKYLINE);
    });
  }
  const frame = (zoneko.animations['idle'] as Animation).frames[0] as Frame;
  const off = Math.floor((px - zoneko.size * scale) / 2);
  drawFrame(img, zoneko, frame, off, off + (tile ? Math.round(scale * 1.5) : -Math.round(scale * 1.5)), scale);
  return img;
}
mkdirSync(join(root, 'public/icons'), { recursive: true });
writeFileSync(join(root, 'public/icons/icon-180.png'), encodePng(icon(180, 5, true)));
writeFileSync(join(root, 'public/icons/icon-192.png'), encodePng(icon(192, 5, true)));
writeFileSync(join(root, 'public/icons/icon-512.png'), encodePng(icon(512, 14, true)));
// maskable: a launcher may cut the tile to a circle 80% of its width; at 10x the mascot (280 px, 396 corner to corner) stays inside it
writeFileSync(join(root, 'public/icons/icon-512-maskable.png'), encodePng(icon(512, 10, true)));
writeFileSync(join(root, 'public/icons/badge-96.png'), encodePng(badge(96, 3)));
const fav = encodePng(icon(64, 2, false));
writeFileSync(join(root, 'public/icons/favicon.png'), fav);
/** favicon.ico: an ICO container may hold a PNG (of 64 px) as-is */
function encodeIco(png: Buffer): Buffer {
  const ico = Buffer.alloc(22);
  ico.writeUInt16LE(0, 0); ico.writeUInt16LE(1, 2); ico.writeUInt16LE(1, 4);
  ico[6] = 64; ico[7] = 64; ico[8] = 0; ico[9] = 0;
  ico.writeUInt16LE(1, 10); ico.writeUInt16LE(32, 12);
  ico.writeUInt32LE(png.length, 14); ico.writeUInt32LE(22, 18);
  return Buffer.concat([ico, png]);
}
writeFileSync(join(root, 'public/favicon.ico'), encodeIco(fav));
console.log('icons: icon-180.png icon-192.png icon-512.png icon-512-maskable.png badge-96.png favicon.png favicon.ico');

// ---------- icons of the quiet themes: shapes instead of a sprite, so they are drawn with soft edges
/** What is at a place of the tile, which is 1 wide and 1 high; null: nothing of the drawing, only the ground. */
type Drawing = (x: number, y: number) => RGBA | null;

/** Samples per pixel, in each direction. */
const FINE = 8;

/** `zoom`: how large the drawing is in the tile. `corner`: how round the tile is, of its width; null: no tile, and the drawing in white. */
function drawn(px: number, drawing: Drawing, ground: RGBA, zoom: number, corner: number | null): Image {
  const img = newImage(px, px);
  for (let py = 0; py < px; py++) {
    for (let qx = 0; qx < px; qx++) {
      const sum = [0, 0, 0];
      let hit = 0;
      for (let i = 0; i < FINE * FINE; i++) {
        const x = (qx + ((i % FINE) + 0.5) / FINE) / px;
        const y = (py + (Math.floor(i / FINE) + 0.5) / FINE) / px;
        const r = corner ?? 0;
        if (Math.hypot(Math.max(r - x, x - 1 + r, 0), Math.max(r - y, y - 1 + r, 0)) > r) continue;
        const part = drawing((x - 0.5) / zoom + 0.5, (y - 0.5) / zoom + 0.5);
        if (corner === null && part === null) continue;
        const c = part ?? ground;
        hit++;
        for (let k = 0; k < 3; k++) sum[k]! += corner === null ? 255 : (c[k] as number);
      }
      if (hit > 0) setPixel(img, qx, py, [Math.round(sum[0]! / hit), Math.round(sum[1]! / hit), Math.round(sum[2]! / hit), Math.round((255 * hit) / FINE ** 2)]);
    }
  }
  return img;
}

/** Night city: a low moon behind the roofs, and the one warning light on the highest mast. */
const NIGHT_ROOFS = [
  { to: 0.27, top: 0.64 },
  { to: 0.33, top: 0.56 },
  { to: 0.51, top: 0.46 }, // (the mast stands on this one)
  { to: 0.66, top: 0.7 },
  { to: 0.8, top: 0.57 },
  { to: 1, top: 0.67 },
];
const nightCity: Drawing = (x, tileY) => {
  const y = tileY - 0.05; // what is left of the moon is in the middle
  if (Math.hypot(x - 0.42, y - 0.24) < 0.062) return [238, 75, 60, 255];
  if (Math.abs(x - 0.42) < 0.02 && y > 0.24) return null;
  if (y > (NIGHT_ROOFS.find(({ to }) => x < to)?.top ?? 1)) return null;
  return Math.hypot(x - 0.52, y - 0.48) < 0.4 ? [214, 211, 202, 255] : null;
};

// The others are of the same family: one large pale shape, cut by the ground.

/** Concrete: a wall with an archway, and a red light beside it. */
const concrete: Drawing = (x, y) => {
  if (Math.hypot(x - 0.7, y - 0.33) < 0.075) return parseColour('#d9675f');
  const wall = Math.max(Math.abs(x - 0.5), Math.abs(y - 0.5)) < 0.36;
  const arch = Math.hypot(x - 0.41, Math.min(y - 0.53, 0)) < 0.155;
  return wall && !arch ? parseColour('#c6c9cd') : null;
};

/** Deep sea: the moon half in the water. */
const deepSea: Drawing = (x, y) => {
  if (Math.hypot(x - 0.5, y - 0.5) > 0.4) return null;
  const wave = y - 0.5 - 0.035 * Math.sin((x - 0.5) * Math.PI * 5);
  if (Math.abs(wave) < 0.035 || Math.abs(wave - 0.17) < 0.035) return null;
  return parseColour(wave < 0 ? '#d7e4e6' : '#7acdbd');
};

/** Midnight: a thin moon and one star. */
const midnight: Drawing = (x, y) => {
  if (Math.hypot(x - 0.68, y - 0.38) < 0.07) return parseColour('#edf0f8');
  return Math.hypot(x - 0.47, y - 0.52) < 0.38 && Math.hypot(x - 0.62, y - 0.4) > 0.33 ? parseColour('#b1b4f3') : null;
};

/** Forest: a fir before the moon. */
const forest: Drawing = (x, y) => {
  const side = Math.abs(x - 0.5);
  const fir = [0.2, 0.36, 0.52].some((top, i) => y > top && y < top + 0.23 && side < (y - top) * (0.62 + 0.12 * i));
  if (fir || (y > 0.7 && side < 0.035)) return null;
  return Math.hypot(x - 0.5, y - 0.5) < 0.4 ? parseColour('#94d3a1') : null;
};

/** Slate: a round stone split into three sheets, each a little further along. */
const slate: Drawing = (x, y) => {
  const across = (x - 0.5) * 0.42 + (y - 0.5) * 0.91;
  if (Math.abs(Math.abs(across) - 0.125) < 0.027) return null;
  const sheet = across < -0.125 ? -1 : across > 0.125 ? 1 : 0;
  const along = (x - 0.5) * 0.91 - (y - 0.5) * 0.42 - sheet * 0.07;
  return Math.hypot(along, across) < 0.38 ? parseColour(['#dde2e6', '#a1c3db', '#6f90a6'][sheet + 1]!) : null;
};

const DRAWINGS: Record<Exclude<ThemeId, 'original'>, Drawing> = { 'night-city': nightCity, concrete, 'deep-sea': deepSea, midnight, forest, slate };
for (const [id, drawing] of Object.entries(DRAWINGS) as [ThemeId, Drawing][]) {
  const folder = join(root, 'public', iconFolder(id));
  const ground = parseColour(themeOf(id).ground);
  const tile = (px: number, zoom = 0.78) => drawn(px, drawing, ground, zoom, 0);
  mkdirSync(folder, { recursive: true });
  const files = {
    'icon-180.png': tile(180),
    'icon-192.png': tile(192),
    'icon-512.png': tile(512),
    'icon-512-maskable.png': tile(512, 0.66), // inside the circle a launcher may cut
    'badge-96.png': drawn(96, drawing, ground, 1, null),
    'favicon.png': drawn(64, drawing, ground, 0.94, 0.2),
  };
  for (const [name, img] of Object.entries(files)) writeFileSync(join(folder, name), encodePng(img));
  writeFileSync(join(folder, 'favicon.ico'), encodeIco(encodePng(files['favicon.png'])));
  console.log('icons of ' + id + ': ' + Object.keys(files).join(' ') + ' favicon.ico');
}
