// Rain over the city: one small tile of slanted streaks, drawn once, then stamped across the
// canvas at an offset that moves down and to the left. A frame costs a handful of drawImage
// calls, whatever the number of streaks.
import { between, rng } from './random.ts';

/** Tile edge in CSS px. */
const TILE = 192;
const STREAKS = 46;
/** How fast it falls, and how far it is blown sideways meanwhile (CSS px per second). */
const FALL = 430;
const DRIFT = -110;

export class Rain {
  private readonly tile: HTMLCanvasElement;
  private readonly edge: number; // device px

  /** `rgb` is the streak colour as "r g b" (the --city-rain token). */
  constructor(dpr: number, rgb: string) {
    this.edge = Math.round(TILE * dpr);
    this.tile = document.createElement('canvas');
    this.tile.width = this.tile.height = this.edge;
    const g = this.tile.getContext('2d') as CanvasRenderingContext2D;
    const r = rng(0x4a1);
    g.lineWidth = Math.max(1, Math.round(dpr * 0.75));
    for (let i = 0; i < STREAKS; i++) {
      const x = between(r, 0, this.edge);
      const y = between(r, 0, this.edge);
      const len = between(r, 7, 15) * dpr;
      g.strokeStyle = 'rgb(' + rgb + ' / ' + between(r, 0.1, 0.3).toFixed(2) + ')';
      // also one tile up and to the right, so streaks that cross an edge continue on the other side
      for (const [ox, oy] of [[0, 0], [this.edge, 0], [0, -this.edge], [this.edge, -this.edge]] as const) {
        g.beginPath();
        g.moveTo(x + ox, y + oy);
        g.lineTo(x + ox + (len * DRIFT) / FALL, y + oy + len);
        g.stroke();
      }
    }
  }

  /** Stamps the rain over a canvas of W x H device px as it is at time t (ms). */
  draw(ctx: CanvasRenderingContext2D, W: number, H: number, t: number, dpr: number): void {
    const e = this.edge;
    const oy = (((t / 1000) * FALL * dpr) % e) - e;
    const ox = ((((t / 1000) * DRIFT * dpr) % e) - e) % e;
    for (let y = oy; y < H; y += e) for (let x = ox; x < W; x += e) ctx.drawImage(this.tile, Math.round(x), Math.round(y));
  }
}
