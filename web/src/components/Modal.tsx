// A dialog in the app's look: a centred panel on desktop, a full-screen sheet on phones.
// Built on the browser's <dialog>, which gives the focus trap, Esc and the backdrop for free.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Accent } from './Panel.tsx';
import './Modal.css';

export type ModalProps = {
  title: string;
  jp?: string;
  accent?: Accent;
  /** 'sheet' fills the screen on phones; 'alert' stays a small centred box everywhere. */
  kind?: 'sheet' | 'alert';
  /** Esc, the close button or a click on the backdrop. */
  onClose: () => void;
  /** Buttons pinned to the bottom edge. */
  footer?: ReactNode;
  children: ReactNode;
};

/** How long the dialog takes to leave when dismissed; keep in step with modal-out in Modal.css. */
const CLOSE_MS = 140;

export function Modal({ title, jp, accent = 'red', kind = 'sheet', onClose, footer, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // showModal() focuses the first control (the close button) unless told otherwise
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => dialog.close();
  }, []);

  // Dismissed by the person (not closed by its owner after an action): with effects on it
  // leaves in a few steps first, then the owner hears about it.
  const dismiss = useCallback(() => {
    if (document.documentElement.dataset['fx'] === 'full') setClosing(true);
    else onClose();
  }, [onClose]);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(onClose, CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);

  return (
    <dialog
      ref={ref}
      className={'modal modal--' + kind + ' accent-' + accent + (closing ? ' is-closing' : '')}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault(); // we close by unmounting, so the owner stays in charge
        dismiss();
      }}
      onClick={(e) => {
        if (e.target === ref.current) dismiss(); // the backdrop belongs to the dialog element itself
      }}
    >
      <div className="modal__frame">
        <header className="modal__head">
          <h2 className="modal__title">{title}</h2>
          {jp && <span className="modal__jp jp">{jp}</span>}
          <button type="button" className="modal__close" onClick={dismiss} aria-label="Close">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
              <path d="M5 5l14 14M19 5L5 19" />
            </svg>
          </button>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__foot">{footer}</footer>}
      </div>
    </dialog>
  );
}
