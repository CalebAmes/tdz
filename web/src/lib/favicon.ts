// The tab's icon: the theme's own, with a dot on it while a session needs the person. The icon is
// drawn onto a canvas with the dot on top and handed to the browser as a data: URL; when nobody
// needs anything the original address is put back.
import { iconFolder, themeOf } from '../../../shared/themes.ts';
import type { Theme } from '../../../shared/themes.ts';

/** Whose icon it is (hooks/useTheme.ts says so at the start). */
let theme: Theme = themeOf('original');
const SIZE = 64;

/** Where the dot sits on an icon of `size` pixels: the top right corner, a third of the icon wide. */
export function dotGeometry(size: number): { cx: number; cy: number; r: number; ring: number } {
  const r = Math.round(size * 0.19);
  const ring = Math.max(1, Math.round(size * 0.05));
  return { cx: size - r - ring, cy: r + ring, r, ring };
}

const iconLink = () => document.querySelector<HTMLLinkElement>('link[rel="icon"]');

/** The address of the icon without a dot. */
let original: string | null = null;
let dotted: string | null = null;
let wanted = false;

function draw(image: HTMLImageElement): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false; // pixel art
  ctx.drawImage(image, 0, 0, SIZE, SIZE);
  const { cx, cy, r, ring } = dotGeometry(SIZE);
  ctx.beginPath();
  ctx.arc(cx, cy, r + ring, 0, Math.PI * 2);
  ctx.fillStyle = theme.ground; // a rim of ink so the dot reads on any tab colour
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = theme.dot;
  ctx.fill();
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null; // a tainted canvas cannot happen with our own icon; if it does, the tab keeps its plain icon
  }
}

function apply(): void {
  const link = iconLink();
  if (!link || original === null) return;
  const href = wanted && dotted ? dotted : original;
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}

/** Shows or removes the dot. The first call that wants it loads the icon once; later calls only swap the address. */
export function setFaviconDot(on: boolean): void {
  wanted = on;
  const link = iconLink();
  if (!link) return;
  original ??= link.getAttribute('href');
  if (on && dotted === null && original !== null) {
    const image = new Image();
    const src = original;
    image.onload = () => {
      if (src !== original) return; // another theme's by now
      dotted = draw(image);
      apply();
    };
    image.src = src;
    return;
  }
  apply();
}

/** Another theme: its icon at once, with the dot if there is one. */
export function setFaviconTheme(next: Theme): void {
  theme = next;
  original = iconFolder(next.id) + 'favicon.png';
  dotted = null;
  apply();
  setFaviconDot(wanted);
}
