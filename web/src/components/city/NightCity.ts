// Draws the distant city on a canvas: layers of skyline drifting at different speeds, lit
// windows that switch on and off, blinking aircraft-warning lights on the tallest roofs, an
// elevated highway near the horizon with the odd passing light streak, a railway behind it
// with a train now and then, an aircraft crossing the sky, rain on some nights, and one small
// lamp on a rooftop for every running session (lamps.ts). No React here.
//
// Cheap by construction. Each layer is drawn once into an offscreen strip a little wider than
// the window, and a frame only copies the strips at their current offsets (one drawImage
// per layer) and adds the few things that change: beacons, streaks, a window switching. A
// strip is redrawn when it has drifted a whole chunk, about once a minute. The sky, the moon
// and the grain are plain CSS behind this canvas (Background.css) and cost nothing per frame.
import { FLICKER_MS, chooseRoof, lampLit, syncLamps } from './lamps.ts';
import type { CitySignal, Lamp, Roof, SignalTone } from './lamps.ts';
import { Rain } from './rain.ts';
import { CHUNK, LAYERS, buildChunk } from './skyline.ts';
import type { Building, LayerSpec } from './skyline.ts';
import { between, rng } from './random.ts';

/** Which city. Fixed, so it is the same skyline every visit (it still never repeats). */
const SEED = 0x7d2;
/** The canvas is taller than the horizon by this factor: the street-level band under it. Keep in step with Background.css. */
export const CANVAS_PER_HORIZON = 1.3;
/** Where each layer stands: this fraction of the skyline's height below the horizon (farther = higher up). */
const BASE = [0, 0.045, 0.1, 0.19];
/** Drift in CSS px per second, per layer: the near ones move faster (parallax). */
const SPEED = [0.9, 1.6, 2.5, 3.6];
/** The highway runs between the two nearest layers (same measure as BASE). */
const HIGHWAY = { base: 0.13, speed: 3 };
/** The railway runs farther off, behind the two nearest layers: a train shows between their buildings. */
const RAILWAY = { base: 0.068 };
/** The session lamps stand on the roofs of the nearest layer. */
const LAMP_LAYER = 3;
/** A lamp's post, and the lamp on it, in CSS px. */
const LAMP_POST = 6;
const LAMP_SIZE = 3;
/** The strips are the only big memory; above this many device pixels the resolution drops. */
const PIXEL_BUDGET = 6_000_000;

type Colours = {
  layers: string[];
  windows: string[];
  beacon: string;
  highway: string;
  lamp: string;
  tail: string;
  head: string;
  signals: Record<SignalTone, string>;
  /** "r g b", for drawing at any opacity */
  rain: string;
};

/** The city's colours are design tokens (--city-*), like every other colour. */
function readColours(el: Element): Colours {
  const s = getComputedStyle(el);
  const v = (name: string) => s.getPropertyValue(name).trim() || '#000';
  return {
    layers: [v('--city-layer-0'), v('--city-layer-1'), v('--city-layer-2'), v('--city-layer-3')],
    windows: ['', v('--city-window-warm'), v('--city-window-bone'), v('--city-window-cold'), v('--city-window-pink')],
    beacon: v('--city-beacon'),
    highway: v('--city-highway'),
    lamp: v('--city-lamp'),
    tail: v('--city-tail'),
    head: v('--city-head'),
    signals: { busy: v('--city-signal-busy'), idle: v('--city-signal-idle'), waiting: v('--city-signal-waiting'), turn: v('--city-signal-turn') },
    rain: v('--city-rain'),
  };
}

type Strip = {
  spec: LayerSpec;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** first chunk drawn in the strip; -1 before the first draw */
  first: number;
  /** the buildings in the strip, with x relative to the strip */
  buildings: Placed[];
  /** device px from the strip's top edge down to the layer's base */
  baseY: number;
};

/** A building in a strip. `id` names it for as long as the city exists: its chunk and its place in it. */
type Placed = Building & { id: number };

type Streak = { lane: number; dir: 1 | -1; x: number; speed: number; len: number; born: number };
/** Something crossing the whole window once, at `speed` CSS px a second. */
type Crossing = { dir: 1 | -1; speed: number; born: number };
/** `height`: how far above the horizon it flies, as a fraction of the skyline's height (under 1: the tallest towers pass in front of it). */
type Aircraft = Crossing & { height: number };
/** `length` in CSS px. */
type Train = Crossing & { length: number };

export class NightCity {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private colours: Colours;
  private strips: Strip[] = [];
  private width = 0; // CSS px
  private height = 0;
  private horizon = 0;
  /** how tall the skyline may stand: the horizon times the --city-rise token */
  private rise = 0;
  private dpr = 1;
  private streaks: Streak[] = [];
  private nextStreak = 0;
  private nextToggle = 0;
  private readonly chance = rng(SEED ^ 0x5eed); // for events only, not for the shape of the city
  private halo: HTMLCanvasElement | null = null;
  private aircraft: Aircraft | null = null;
  private nextAircraft = 0;
  private train: Train | null = null;
  private nextTrain = 0;
  private readonly lamps = new Map<string, Lamp>();
  private lampHalos: Partial<Record<SignalTone, HTMLCanvasElement>> = {};
  private raining = false;
  private rain: Rain | null = null;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d canvas');
    this.canvas = canvas;
    this.ctx = ctx;
    this.colours = readColours(canvas);
  }

  /** One lamp per running session, in the colour of its state (lamps.ts). Call whenever the sessions change. */
  setSignals(signals: readonly CitySignal[]): void {
    syncLamps(this.lamps, signals, performance.now());
  }

  /** Rain or not. It is drawn from the next frame on. */
  setRain(raining: boolean): void {
    this.raining = raining;
    if (!raining) this.rain = null;
  }

  /** Fits the canvas to its CSS box. Returns false when the box has not changed size. */
  resize(): boolean {
    const w = Math.round(this.canvas.clientWidth);
    const h = Math.round(this.canvas.clientHeight);
    const rise = (h / CANVAS_PER_HORIZON) * (parseFloat(getComputedStyle(this.canvas).getPropertyValue('--city-rise')) || 1);
    if (w === this.width && h === this.height && rise === this.rise) return false;
    this.width = w;
    this.height = h;
    this.horizon = h / CANVAS_PER_HORIZON;
    this.rise = rise;
    this.colours = readColours(this.canvas);

    const chunks = Math.ceil(w / CHUNK) + 1;
    const stripHeights = LAYERS.map((l) => this.stripTop(l));
    const cssPixels = chunks * CHUNK * stripHeights.reduce((a, b) => a + b, 0) + w * h;
    this.dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(PIXEL_BUDGET / cssPixels)));

    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.strips = LAYERS.map((spec, i) => {
      const canvas = this.strips[i]?.canvas ?? document.createElement('canvas');
      canvas.width = Math.round(chunks * CHUNK * this.dpr);
      canvas.height = Math.round((stripHeights[i] as number) * this.dpr);
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
      return { spec, canvas, ctx, first: -1, buildings: [], baseY: canvas.height };
    });
    this.halo = this.makeHalo(this.colours.beacon, 6);
    this.lampHalos = {};
    this.rain = null; // made again at the new resolution when next drawn
    for (const lamp of this.lamps.values()) lamp.home = null; // the roofs are all new
    return true;
  }

  /** Height of a layer's strip above its base, in CSS px: the tallest tower plus its mast. */
  private stripTop(spec: LayerSpec): number {
    return Math.ceil(spec.maxH * this.rise * 1.05 * 1.32 + 10);
  }

  /** Where something stands, in device px from the top: `base` is a BASE-style fraction. */
  private groundY(base: number): number {
    return Math.round((this.horizon + base * this.rise) * this.dpr);
  }

  /**
   * Draws the city as it is at time t (ms). `live` also lets windows switch and cars pass.
   * Returns true while something quick is crossing it (cars, a train, rain): the caller draws
   * again sooner then (NightSky.tsx).
   */
  draw(t: number, live: boolean): boolean {
    if (!this.width) return false;
    const { ctx, dpr } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (live) this.events(t);
    ctx.clearRect(0, 0, W, H);
    if (live) this.drawAircraft(t);

    this.strips.forEach((strip, i) => {
      const offset = (SPEED[i] as number) * (t / 1000); // CSS px drifted so far
      const first = Math.floor(offset / CHUNK);
      if (first !== strip.first) this.paintStrip(strip, first);
      const baseY = this.groundY(BASE[i] as number);
      const dx = Math.round((first * CHUNK - offset) * dpr);
      ctx.drawImage(strip.canvas, dx, baseY - strip.baseY);
      // the ground this layer stands on, down to the bottom edge
      ctx.fillStyle = this.colours.layers[i] as string;
      ctx.fillRect(0, baseY, W, H - baseY);
      this.beacons(strip, dx, baseY, t, i);
      if (i === 1) this.railway(t, live);
      if (i === 2) this.highway(t);
      if (i === LAMP_LAYER) this.drawLamps(strip, dx, baseY, t, live);
    });
    if (this.raining) {
      this.rain ??= new Rain(dpr, this.colours.rain);
      this.rain.draw(ctx, W, H, live ? t : 0, dpr);
    }
    return live && (this.raining || this.streaks.length > 0 || this.train !== null);
  }

  private paintStrip(strip: Strip, first: number): void {
    const { ctx, canvas } = strip;
    const { dpr } = this;
    const i = strip.spec.depth;
    strip.first = first;
    strip.buildings = [];
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const chunks = Math.round(canvas.width / dpr / CHUNK);
    for (let c = 0; c < chunks; c++) {
      buildChunk(strip.spec, first + c, this.rise, SEED).forEach((b, n) => {
        const placed = { ...b, x: b.x + c * CHUNK, id: (first + c) * 1000 + n };
        strip.buildings.push(placed);
        this.paintBuilding(strip, placed, i);
      });
    }
  }

  /** A rectangle given in CSS px relative to a building's left edge and base, snapped to device pixels. */
  private rect(ctx: CanvasRenderingContext2D, strip: Strip, b: Building, x: number, y: number, w: number, h: number): void {
    const d = this.dpr;
    const x0 = Math.round((b.x + x) * d);
    const x1 = Math.round((b.x + x + w) * d);
    const y1 = strip.baseY - Math.round(y * d);
    const y0 = strip.baseY - Math.round((y + h) * d);
    ctx.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
  }

  private paintBuilding(strip: Strip, b: Building, depth: number): void {
    const { ctx } = strip;
    ctx.fillStyle = this.colours.layers[depth] as string;
    this.rect(ctx, strip, b, 0, 0, b.w, b.h);
    for (const k of b.blocks) {
      if (b.roof === 'slant' && k.w === 0) {
        // a sloped roof, rising to the right
        const d = this.dpr;
        ctx.beginPath();
        ctx.moveTo(Math.round(b.x * d), strip.baseY - Math.round(b.h * d));
        ctx.lineTo(Math.round((b.x + b.w) * d), strip.baseY - Math.round((b.h + k.h) * d));
        ctx.lineTo(Math.round((b.x + b.w) * d), strip.baseY - Math.round(b.h * d));
        ctx.fill();
      } else {
        this.rect(ctx, strip, b, k.x, k.y, k.w, k.h);
      }
    }
    if (b.mast) this.rect(ctx, strip, b, b.mast.x, b.mast.y, 1, b.mast.h);
    if (b.roof === 'tank') {
      // the tank's legs
      const k = b.blocks[0];
      if (k) {
        this.rect(ctx, strip, b, k.x + 1, b.h, 1, 3);
        this.rect(ctx, strip, b, k.x + k.w - 2, b.h, 1, 3);
      }
    }
    if (b.windows) {
      const g = b.windows;
      for (let row = 0; row < g.rows; row++) {
        for (let col = 0; col < g.cols; col++) {
          const c = g.lit[row * g.cols + col] as number;
          if (c) this.paintWindow(strip, b, row, col, c);
        }
      }
    }
    if (b.sign) {
      const s = b.sign;
      ctx.fillStyle = this.colours.windows[s.colour] as string;
      const step = s.h / s.glyphs;
      for (let g = 0; g < s.glyphs; g++) this.rect(ctx, strip, b, s.x, s.y + s.h - (g + 1) * step + 1, s.w, Math.max(2, step - 2));
    }
  }

  /** Paints one window lit (colour) or dark (0). Farther windows are dimmer. */
  private paintWindow(strip: Strip, b: Building, row: number, col: number, colour: number): void {
    const g = b.windows;
    if (!g) return;
    const { ctx } = strip;
    const x = g.x + col * g.pitchX;
    const y = g.y + row * g.pitchY;
    ctx.fillStyle = this.colours.layers[strip.spec.depth] as string;
    this.rect(ctx, strip, b, x, y, g.w, g.h);
    if (!colour) return;
    ctx.globalAlpha = 0.45 + 0.17 * strip.spec.depth;
    ctx.fillStyle = this.colours.windows[colour] as string;
    this.rect(ctx, strip, b, x, y, g.w, g.h);
    ctx.globalAlpha = 1;
  }

  /** Red warning lights: on for a moment, off for longer, each tower on its own rhythm. */
  private beacons(strip: Strip, dx: number, baseY: number, t: number, depth: number): void {
    const { ctx, dpr, halo } = this;
    const size = depth >= 2 ? 2 : 1;
    for (const b of strip.buildings) {
      if (!b.beacons.length) continue;
      const left = dx + b.x * dpr;
      if (left + b.w * dpr < 0 || left > this.canvas.width) continue;
      const period = 1700 + (b.x % 7) * 160;
      const phase = (b.x * 97 + b.h * 13) % period;
      if ((t + phase) % period > 520) continue;
      for (const p of b.beacons) {
        const x = Math.round(left + p.x * dpr);
        const y = Math.round(baseY - (p.y + 1) * dpr);
        if (halo && depth >= 1) ctx.drawImage(halo, x - halo.width / 2 + dpr / 2, y - halo.height / 2 + dpr / 2);
        ctx.fillStyle = this.colours.beacon;
        ctx.fillRect(x - Math.floor((size - 1) / 2) * dpr, y - (size - 1) * dpr, Math.ceil(size * dpr), Math.ceil(size * dpr));
      }
    }
  }

  /** A small soft disc drawn once, stamped behind a lit lamp: the light on the haze around it. */
  private makeHalo(colour: string, radius: number): HTMLCanvasElement {
    const r = Math.round(radius * this.dpr);
    const c = document.createElement('canvas');
    c.width = c.height = r * 2;
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    const grad = g.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, colour);
    grad.addColorStop(1, 'transparent');
    g.globalAlpha = 0.35;
    g.fillStyle = grad;
    g.fillRect(0, 0, r * 2, r * 2);
    return c;
  }

  /**
   * The session lamps: each on a short post on the roof of a building of the nearest layer.
   * A lamp whose building has drifted out on the left is handed on to one coming in on the right.
   */
  private drawLamps(strip: Strip, dx: number, baseY: number, t: number, live: boolean): void {
    if (!this.lamps.size) return;
    const { ctx, dpr } = this;
    const W = this.width;
    const byId = new Map<number, Placed>();
    const roofs: Roof[] = [];
    for (const b of strip.buildings) {
      const x = dx / dpr + b.x + b.w / 2;
      if (x < 6 || x > W - 6) continue; // in sight, and not cut by the window's edge
      byId.set(b.id, b);
      roofs.push({ id: b.id, x, h: b.h });
    }
    const taken = new Set<number>();
    for (const lamp of this.lamps.values()) if (lamp.home !== null && byId.has(lamp.home)) taken.add(lamp.home);
    let n = 0;
    for (const lamp of this.lamps.values()) {
      if (lamp.home === null || !byId.has(lamp.home)) {
        // a first roof somewhere in the lamp's own stretch of the window, so lamps spread out;
        // a lamp that lost its roof at the left edge gets one near the right edge
        const moved = lamp.home !== null;
        const [from, to] = moved ? [W * 0.7, W] : [(W * n) / this.lamps.size, (W * (n + 1)) / this.lamps.size];
        lamp.home = chooseRoof(roofs, taken, from, to);
        if (lamp.home !== null) taken.add(lamp.home);
        if (moved) lamp.since = t;
      }
      n++;
      const b = lamp.home === null ? undefined : byId.get(lamp.home);
      if (!b) continue;
      const x = Math.round(dx + (b.x + Math.floor(b.w / 2)) * dpr);
      const roof = baseY - Math.round(b.h * dpr);
      const post = Math.round(LAMP_POST * dpr);
      const size = Math.round(LAMP_SIZE * dpr);
      ctx.fillStyle = this.colours.layers[LAMP_LAYER] as string;
      ctx.fillRect(x, roof - post, Math.max(1, Math.round(dpr)), post);
      if (!lampLit(lamp, t, live)) continue;
      const halo = (this.lampHalos[lamp.tone] ??= this.makeHalo(this.colours.signals[lamp.tone], 7));
      ctx.drawImage(halo, x - halo.width / 2 + size / 2, roof - post - size / 2 - halo.height / 2);
      ctx.globalAlpha = lamp.tone === 'idle' ? 0.7 : 1;
      ctx.fillStyle = this.colours.signals[lamp.tone];
      ctx.fillRect(x - Math.floor(size / 2) + Math.round(dpr / 2), roof - post - size, size, size);
      ctx.globalAlpha = 1;
    }
    // a lamp whose session has ended is dropped once it has flickered out
    for (const lamp of this.lamps.values()) {
      if (lamp.goneAt !== null && t - lamp.goneAt >= FLICKER_MS) this.lamps.delete(lamp.id);
    }
  }

  /** An aircraft high over the city: a steady red light and a white strobe, crossing slowly. */
  private drawAircraft(t: number): void {
    const a = this.aircraft;
    if (!a) return;
    const { ctx, dpr } = this;
    const W = this.canvas.width;
    const travelled = ((a.speed * (t - a.born)) / 1000) * dpr;
    const x = Math.round(a.dir > 0 ? travelled : W - travelled);
    if (x < -4 * dpr || x > W + 4 * dpr) {
      this.aircraft = null;
      return;
    }
    const y = Math.round((this.horizon - a.height * this.rise) * dpr);
    const px = Math.max(1, Math.round(dpr));
    ctx.fillStyle = this.colours.beacon;
    ctx.fillRect(x, y, px, px);
    if ((t - a.born) % 1300 < 140) {
      ctx.fillStyle = this.colours.head;
      ctx.fillRect(x - a.dir * 2 * px, y, px, px);
    }
  }

  /** The railway: a thin viaduct behind the nearer buildings and, now and then, a train of lit windows on it. */
  private railway(t: number, live: boolean): void {
    const { ctx, dpr } = this;
    const W = this.canvas.width;
    const deck = this.groundY(RAILWAY.base);
    const px = Math.max(1, Math.round(dpr));
    ctx.fillStyle = this.colours.highway;
    ctx.fillRect(0, deck, W, px);
    const tr = this.train;
    if (!live || !tr) return;
    const len = tr.length * dpr;
    const travelled = ((tr.speed * (t - tr.born)) / 1000) * dpr;
    const head = tr.dir > 0 ? travelled : W - travelled; // where the front of the train is
    if (tr.dir > 0 ? head - len > W : head + len < 0) {
      this.train = null;
      return;
    }
    // cars of five windows, a dark gap between cars; the body is the viaduct's own dark
    const pitch = 3 * px;
    const y = deck - 2 * px;
    ctx.fillStyle = this.colours.highway;
    ctx.fillRect(Math.round(Math.min(head, head - tr.dir * len)), y - px, Math.round(len), 3 * px);
    ctx.fillStyle = this.colours.windows[2] as string;
    ctx.globalAlpha = 0.85;
    for (let i = 1; i * pitch < len - pitch; i++) {
      if (i % 6 === 0) continue;
      ctx.fillRect(Math.round(head - tr.dir * i * pitch), y, 2 * px, px);
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.colours.head;
    ctx.fillRect(Math.round(head), y, px, px);
  }

  /** The elevated highway: a deck on pillars, sodium lamps along it, and whatever is driving. */
  private highway(t: number): void {
    const { ctx, dpr } = this;
    const W = this.canvas.width;
    const deck = this.groundY(HIGHWAY.base);
    const ground = this.groundY(BASE[3] as number);
    const thick = Math.max(2, Math.round(this.rise * 0.012 * dpr));
    const offset = ((HIGHWAY.speed * t) / 1000) * dpr;
    ctx.fillStyle = this.colours.highway;
    ctx.fillRect(0, deck, W, thick);
    const span = Math.round(64 * dpr);
    const pillar = Math.max(2, Math.round(2 * dpr));
    for (let x = -(offset % span); x < W; x += span) ctx.fillRect(Math.round(x), deck, pillar, ground - deck);
    // lamps on the parapet, every half span
    ctx.fillStyle = this.colours.lamp;
    const lamp = Math.max(1, Math.round(dpr));
    for (let x = -(offset % (span / 2)); x < W; x += span / 2) ctx.fillRect(Math.round(x), deck - lamp, lamp, lamp);

    for (const s of this.streaks) {
      const x = s.x + ((s.dir * s.speed * (t - s.born)) / 1000) * dpr;
      const y = deck - Math.round((s.lane ? 2.5 : 1) * dpr) - lamp;
      const len = s.len * dpr;
      const tailX = x - s.dir * len;
      const grad = ctx.createLinearGradient(tailX, 0, x, 0);
      const colour = s.dir > 0 ? this.colours.tail : this.colours.head;
      grad.addColorStop(0, 'transparent');
      grad.addColorStop(1, colour);
      ctx.fillStyle = grad;
      ctx.fillRect(Math.min(x, tailX), y, len, Math.max(1, Math.round(dpr)));
    }
  }

  /** The things that happen now and then: a window switching, a car on the highway. */
  private events(t: number): void {
    const r = this.chance;
    const W = this.canvas.width;
    this.streaks = this.streaks.filter((s) => {
      const x = s.x + ((s.dir * s.speed * (t - s.born)) / 1000) * this.dpr;
      return s.dir > 0 ? x - s.len * this.dpr < W : x + s.len * this.dpr > 0;
    });
    if (t >= this.nextStreak) {
      if (this.nextStreak && this.streaks.length < 3) {
        const dir = r() < 0.5 ? 1 : -1;
        const len = between(r, 40, 130);
        this.streaks.push({ lane: dir > 0 ? 0 : 1, dir, x: dir > 0 ? 0 : W, speed: between(r, 90, 170), len, born: t });
      }
      this.nextStreak = t + between(r, 2500, 8000);
    }
    if (t >= this.nextToggle) {
      if (this.nextToggle) this.toggleWindow();
      this.nextToggle = t + between(r, 250, 900);
    }
    // rarer sights. The first of each comes soon after the city appears; then they keep their distance.
    if (t >= this.nextAircraft) {
      if (this.nextAircraft && !this.aircraft) this.aircraft = { dir: r() < 0.5 ? 1 : -1, speed: between(r, 16, 30), born: t, height: between(r, 0.5, 0.95) };
      this.nextAircraft = t + (this.nextAircraft ? between(r, 40_000, 110_000) : between(r, 4000, 15_000));
    }
    if (t >= this.nextTrain) {
      if (this.nextTrain && !this.train) this.train = { dir: r() < 0.5 ? 1 : -1, speed: between(r, 38, 56), born: t, length: between(r, 70, 130) };
      this.nextTrain = t + (this.nextTrain ? between(r, 45_000, 100_000) : between(r, 8000, 24_000));
    }
  }

  /** Switches one window in one of the nearer layers on or off, in place in its strip. */
  private toggleWindow(): void {
    const r = this.chance;
    const strip = this.strips[1 + Math.floor(r() * 3)];
    if (!strip?.buildings.length) return;
    const b = strip.buildings[Math.floor(r() * strip.buildings.length)];
    const g = b?.windows;
    if (!b || !g) return;
    const i = Math.floor(r() * g.lit.length);
    const next = g.lit[i] ? 0 : 1 + Math.floor(r() * 2); // lights come on warm or bone
    g.lit[i] = next;
    this.paintWindow(strip, b, Math.floor(i / g.cols), i % g.cols, next);
  }
}
