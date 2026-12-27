// The terminal's colours and font come from the design tokens (src/styles/tokens.css),
// so the terminal looks native to the app and a re-skin only touches the tokens.
import type { ITheme } from '@xterm/xterm';

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;

function token(style: CSSStyleDeclaration, name: string): string {
  return style.getPropertyValue(name).trim();
}

export function readTerminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const theme: ITheme = {
    background: token(style, '--term-bg'),
    foreground: token(style, '--term-fg'),
    cursor: token(style, '--term-cursor'),
    cursorAccent: token(style, '--term-cursor-text'),
    selectionBackground: token(style, '--term-selection'),
    scrollbarSliderBackground: token(style, '--term-scrollbar'),
    scrollbarSliderHoverBackground: token(style, '--term-scrollbar'),
    scrollbarSliderActiveBackground: token(style, '--term-scrollbar'),
  };
  for (const name of ANSI) {
    theme[name] = token(style, '--ansi-' + name);
    const bright = ('bright' + name[0]?.toUpperCase() + name.slice(1)) as `bright${Capitalize<typeof name>}`;
    theme[bright] = token(style, '--ansi-bright-' + name);
  }
  return theme;
}

export function readTerminalFontFamily(): string {
  return token(getComputedStyle(document.documentElement), '--font-mono');
}

/** The default font size for this device (the token differs between desktop and phone). */
export function readDefaultFontSize(): number {
  const px = parseFloat(token(getComputedStyle(document.documentElement), '--term-font-size'));
  return Number.isFinite(px) && px > 0 ? px : 14;
}

/** One character from each range of the symbol faces: they are fetched by unicode-range, so asking needs a sample. */
const SYMBOL_SAMPLE = '⏺⠋';
/** A font that has not arrived after this long is not waited for; the terminal opens with the fallback. */
const FONT_WAIT_MS = 3000;

/**
 * Resolves when the terminal's fonts are usable. xterm measures the cell size once and caches
 * the width of every character it draws, so it must not start on fallback fonts. The first two
 * entries of --font-mono are the bundled faces: the mono font and its symbol fallback.
 */
export async function terminalFontReady(fontSize: number): Promise<void> {
  const [mono = 'monospace', symbols = 'monospace'] = readTerminalFontFamily().split(',');
  const size = fontSize + 'px ';
  const loaded = Promise.all([document.fonts.load(size + mono), document.fonts.load('bold ' + size + mono), document.fonts.load(size + symbols, SYMBOL_SAMPLE)]);
  const gaveUp = new Promise((resolve) => window.setTimeout(resolve, FONT_WAIT_MS));
  try {
    await Promise.race([loaded, gaveUp]);
  } catch {
    // no font loading API or a font failed: the terminal still works with the fallback
  }
}
