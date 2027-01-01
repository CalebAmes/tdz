// A guess at the size the terminal view will have, made before it exists, so a new session
// can be launched at roughly the right size and the agent does not have to repaint at once.
// The terminal corrects the size itself when it attaches, so being a little off is harmless.
import { MAX_COLS, MAX_ROWS, MIN_COLS, MIN_ROWS } from '../../../../shared/api.ts';
import { DESKTOP_QUERY } from '../../hooks/useMediaQuery.ts';
import { isZen } from '../../hooks/useZen.ts';
import { prefsFor } from './dockPrefs.ts';
import { readTerminalFontFamily } from './theme.ts';
import { currentTermFontSize } from './useTermFontSize.ts';

/** Pixels around the terminal grid inside its pane: padding plus the scrollbar lane (see Terminal.css). */
const PANE_CHROME_X = 8 + 14;
const PANE_CHROME_Y = 6;

function tokenPx(style: CSSStyleDeclaration, name: string): number {
  const n = parseFloat(style.getPropertyValue(name));
  return Number.isFinite(n) ? n : 0;
}

export function estimateTerminalSize(): { cols: number; rows: number } | null {
  const probe = document.createElement('span');
  probe.textContent = 'W'.repeat(32);
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;line-height:normal;font-size:' + currentTermFontSize() + 'px';
  probe.style.fontFamily = readTerminalFontFamily();
  document.body.append(probe);
  const rect = probe.getBoundingClientRect();
  probe.remove();
  const cellW = rect.width / 32;
  const cellH = Math.ceil(rect.height);
  if (!(cellW > 0) || !(cellH > 0)) return null;

  const style = getComputedStyle(document.documentElement);
  const header = tokenPx(style, '--thead-h');
  let width = window.innerWidth;
  let height = window.innerHeight - header;
  const zen = isZen();
  const desktop = zen || window.matchMedia(DESKTOP_QUERY).matches;
  // the input bars under the terminal (see keybar/KeyBar.css, compose/ComposeBar.css)
  const dock = prefsFor(desktop ? 'desktop' : 'phone');
  const gap = tokenPx(style, '--key-gap');
  if (dock.keys) height -= tokenPx(style, '--keybar-h') + 1;
  if (dock.compose) height -= tokenPx(style, '--tap') + 2 * gap + 1;
  if (zen) {
    // the list, and the margins around the terminal (see zen.css)
    width -= tokenPx(style, '--slist-w') + tokenPx(style, '--zen-left') + tokenPx(style, '--zen-right');
    height -= tokenPx(style, '--zen-foot');
  } else if (desktop) {
    // sidebar, session list, and the page padding around the two panes (see Sessions.css)
    const pad = tokenPx(style, '--sp-4');
    width -= tokenPx(style, '--sidebar-w') + tokenPx(style, '--slist-w') + 3 * pad + 2;
    height -= tokenPx(style, '--strip-h') + 2 * pad + 2;
  }
  const cols = Math.floor((width - PANE_CHROME_X) / cellW);
  const rows = Math.floor((height - PANE_CHROME_Y) / cellH);
  return { cols: Math.min(MAX_COLS, Math.max(MIN_COLS, cols)), rows: Math.min(MAX_ROWS, Math.max(MIN_ROWS, rows)) };
}
