import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { copyText } from '../archive/copyText.ts';
import { useToast } from '../Toaster.tsx';
import { usePress } from './keybar/usePress.ts';
import { sameSpot } from './selectText.ts';
import type { Span } from './selectText.ts';
import './SelectSheet.css';

export type SelectSheetProps = {
  text: string;
  /** Opened by a long press: what was pressed, to show and to have selected. null: the end is shown. */
  spot: Span | null;
  /** The same with the output from before it, once it is there (null: there is none to be had). */
  fuller?: Promise<string | null>;
  /** The terminal's own, so what fits its width fits here. */
  fontSize: number;
  onClose: () => void;
};

const COPIED_MS = 1600;

/** The part of the page's selection that lies in `body`, if anything is selected there. */
function selectedIn(body: HTMLElement | null): Range | null {
  const selection = document.getSelection();
  if (!body || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return body.contains(range.commonAncestorContainer) ? range : null;
}

function select(range: Range) {
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/**
 * The terminal's text as ordinary page text, to select and copy with the phone's own
 * long-press, handles and menu. xterm.js draws its own selection with mouse events, which a
 * finger on a phone does not produce (and a drag there scrolls).
 */
export function SelectSheet({ text, spot, fuller, fontSize, onClose }: SelectSheetProps) {
  const body = useRef<HTMLPreElement>(null);
  const [shown, setShown] = useState({ text, spot });
  /** How far above the end the view was when a fuller text took this one's place. */
  const aboveEnd = useRef(0);
  const [picked, setPicked] = useState('');
  const [copied, setCopied] = useState(false);
  const notify = useToast();
  const touchFirst = useMediaQuery('(pointer: coarse)');

  useLayoutEffect(() => {
    const el = body.current;
    const node = el?.firstChild;
    if (!el) return;
    if (!shown.spot || !(node instanceof Text) || node.length === 0) {
      el.scrollTop = el.scrollHeight - aboveEnd.current; // (0: the end, where the latest output is)
      return;
    }
    const { from, to } = shown.spot;
    const range = document.createRange();
    const start = from < to ? from : Math.max(0, from - 1); // (where there is nothing to select: the character before it says where)
    range.setStart(node, start);
    range.setEnd(node, Math.max(start + 1, to));
    const [place, box] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
    el.scrollTop += place.top + place.height / 2 - (box.top + box.height / 2);
    if (from < to) select(range);
  }, [shown]);

  // The fuller text takes the place of this one: at once while nobody has touched it, at the place
  // that was pressed; later only between two touches and never under a selection somebody is making.
  useEffect(() => {
    const el = body.current;
    if (!el || !fuller) return;
    let whole: string | null = null;
    let touched = false;
    let fingers = 0;
    function swap() {
      if (whole === null || (touched && (fingers > 0 || selectedIn(el)))) return;
      const there = spot && sameSpot(text, spot, whole);
      if (spot && !there) return; // what was pressed is not in it (another pane, tmux's own status line): this text stays
      aboveEnd.current = touched ? el!.scrollHeight - el!.scrollTop : 0;
      setShown({ text: whole, spot: touched ? null : there });
      whole = null;
    }
    const onTouch = (event: TouchEvent) => {
      touched = true;
      fingers = event.touches.length;
      swap();
    };
    const onPointer = () => (touched = true);
    const touches = ['touchstart', 'touchend', 'touchcancel'] as const;
    for (const type of touches) el.addEventListener(type, onTouch, { passive: true });
    el.addEventListener('pointerdown', onPointer);
    document.addEventListener('selectionchange', swap);
    let gone = false;
    void fuller.then((found) => {
      if (gone) return;
      whole = found;
      swap();
    });
    return () => {
      gone = true;
      for (const type of touches) el.removeEventListener(type, onTouch);
      el.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('selectionchange', swap);
    };
  }, [text, spot, fuller]);

  useEffect(() => {
    const note = () => setPicked(selectedIn(body.current)?.toString() ?? '');
    note();
    document.addEventListener('selectionchange', note);
    return () => document.removeEventListener('selectionchange', note);
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  // With a keyboard Esc closes it, before anything under it hears the key.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close.current();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // A tap on the button may take the selection away before its click arrives: what counts is what was selected as the finger came down.
  const atPress = useRef<{ text: string; range: Range | null } | null>(null);
  const press = usePress({
    onClickOnly: true, // the clipboard is only given to a click
    onPress() {
      const { text: chosen, range } = atPress.current ?? { text: picked, range: selectedIn(body.current) };
      atPress.current = null;
      void copyText(chosen || shown.text).then((done) => {
        if (range && !selectedIn(body.current)) select(range);
        setCopied(done);
        if (!done) notify('Could not copy: use the Copy in the menu your phone shows for a selection');
      });
    },
  });

  return (
    <div className="selsheet" role="dialog" aria-label="Select text">
      <header className="selsheet__head">
        <span className="selsheet__title">Select text</span>
        <span className="selsheet__hint">{touchFirst ? 'long-press to select' : 'drag to select, Esc to close'}</span>
        <span
          onPointerDownCapture={() => {
            atPress.current = { text: picked, range: selectedIn(body.current)?.cloneRange() ?? null };
          }}
        >
          <button type="button" className="selsheet__btn selsheet__btn--copy" {...press}>
            {copied ? 'Copied' : picked ? 'Copy' : 'Copy all'}
          </button>
        </span>
        <button type="button" className="selsheet__btn selsheet__btn--done" onClick={onClose}>
          Done
        </button>
      </header>
      <pre className="selsheet__text" style={{ fontSize }} ref={body}>
        {shown.text}
      </pre>
    </div>
  );
}
