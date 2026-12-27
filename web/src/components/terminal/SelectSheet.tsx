import { useLayoutEffect, useRef, useState } from 'react';
import './SelectSheet.css';

export type SelectSheetProps = {
  text: string;
  onClose: () => void;
};

/**
 * The terminal's text as ordinary page text, to select and copy with the phone's own
 * long-press, handles and menu. xterm.js draws its own selection with mouse events, which a
 * finger on a phone does not produce (and a drag there scrolls).
 */
export function SelectSheet({ text, onClose }: SelectSheetProps) {
  const body = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const canCopy = typeof navigator.clipboard?.writeText === 'function';

  // start at the end, where the latest output is
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight;
  }, []);

  function copyAll() {
    void navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }

  return (
    <div className="selsheet" role="dialog" aria-label="Select text">
      <header className="selsheet__head">
        <span className="selsheet__title">Select text</span>
        <span className="selsheet__hint">long-press to select</span>
        {canCopy && (
          <button type="button" className="selsheet__btn" onClick={copyAll}>
            {copied ? 'Copied' : 'Copy all'}
          </button>
        )}
        <button type="button" className="selsheet__btn selsheet__btn--done" onClick={onClose}>
          Done
        </button>
      </header>
      <pre className="selsheet__text" ref={body}>
        {text}
      </pre>
    </div>
  );
}
