// The first time in zen mode: which theme? It is a choice, so there is no way to close it; Cmd+. leaves
// zen mode as always, and then it asks again the next time. The page behind is shown in the theme looked at.
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { pickZenTheme, previewZenTheme, useZenTheme } from '../../hooks/useZen.ts';
import { ZEN_THEMES, nextSwatch } from '../../lib/zen.ts';
import type { ZenTheme } from '../../lib/zen.ts';
import './ZenPicker.css';

/** Zen mode in small, in a theme's own colors: [the color's class, left, top, width] of each line. */
const LINES = [
  ['dim', 15, 27, 20],
  ['bright', 15, 39, 24],
  ['dim', 15, 51, 17],
  ['bright', 56, 15, 38],
  ['text', 56, 31, 62],
  ['red', 62, 41, 54],
  ['green', 62, 51, 66],
  ['green', 62, 61, 40],
  ['blue', 56, 75, 30],
] as const;
const Miniature = ({ id }: { id: ZenTheme }) => (
  <svg className={'zpick__mini zswatch--' + id} viewBox="0 0 160 104" aria-hidden="true">
    <rect className="zpick__ground" width="160" height="104" />
    <rect className="zpick__row" x="5" y="35" width="40" height="11" rx="3" />
    <circle className="zpick__busy" cx="10" cy="28.5" r="1.75" />
    <circle className="zpick__needs" cx="10" cy="40.5" r="1.75" />
    <circle className="zpick__dim" cx="10" cy="52.5" r="1.75" />
    {LINES.map(([color, x, y, width], i) => (
      <rect key={i} className={'zpick__' + color} x={x} y={y} width={width} height="3" rx="1.5" />
    ))}
    <rect className="zpick__accent" x="90" y="73" width="4" height="7" />
    <rect className="zpick__bar" x="56" y="90" width="96" height="6" />
  </svg>
);

export function ZenPicker() {
  const ref = useRef<HTMLDialogElement>(null);
  const shown = useZenTheme();

  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal(); // nothing behind it can be reached, by keys neither
    dialog.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, []);
  // before it leaves the page: then the focus goes back to where it was
  useLayoutEffect(() => {
    const dialog = ref.current!;
    return () => dialog.close();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') event.preventDefault(); // a browser closes a dialog at the second Esc, asked or not
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const swatches = [...ref.current!.querySelectorAll<HTMLElement>('.zpick__one')];
    const columns = swatches.filter((swatch) => swatch.offsetTop === swatches[0]!.offsetTop).length;
    const next = nextSwatch(event.key, ZEN_THEMES.findIndex((theme) => theme.id === shown), columns);
    if (next === null) return;
    event.preventDefault();
    swatches[next]!.focus();
    previewZenTheme(ZEN_THEMES[next]!.id);
  };
  const onPoint = (event: MouseEvent<HTMLElement>, id: ZenTheme) => {
    if (event.movementX === 0 && event.movementY === 0) return; // it came up under a pointer at rest
    event.currentTarget.focus();
    previewZenTheme(id);
  };

  return (
    <dialog ref={ref} className="zpick" aria-label="Zen theme" onKeyDown={onKeyDown} onCancel={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault() /* the focus stays on the swatch */}>
      <p className="zpick__title">
        <span className="zpick__sign" lang="ja" aria-hidden="true">
          禅
        </span>
        zen
      </p>
      <div className="zpick__themes" role="radiogroup" aria-label="Zen theme">
        {ZEN_THEMES.map(({ id, name }) => (
          <button key={id} type="button" role="radio" className="zpick__one" aria-checked={shown === id} tabIndex={shown === id ? 0 : -1} onMouseMove={(e) => onPoint(e, id)} onClick={() => pickZenTheme(id)}>
            <Miniature id={id} />
            {name}
          </button>
        ))}
      </div>
    </dialog>
  );
}
