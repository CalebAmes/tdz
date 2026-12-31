// A small drop-down of actions behind one button (the "⋯" in the phone terminal header).
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import './Menu.css';

export type MenuProps = {
  /** for screen readers and the tooltip */
  label: string;
  /** content of the button */
  trigger: ReactNode;
  /** The menu's content; call close() from an item that should dismiss the menu. */
  children: (close: () => void) => ReactNode;
  /** 'wide': the trigger is a labelled button rather than a 44px icon square. */
  shape?: 'icon' | 'wide';
  /** A few characters under the icon, inside the button: they take no room of their own. */
  badge?: ReactNode;
};

export function Menu({ label, trigger, children, shape = 'icon', badge }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className={'menu menu--' + shape} ref={root}>
      <button type="button" className="menu__trigger" aria-label={label} title={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {trigger}
        {badge}
      </button>
      {open && (
        <div className="menu__sheet" id={id} role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** One tappable row in a menu. */
export function MenuItem({ onSelect, danger, disabled, children }: { onSelect: () => void; danger?: boolean; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" className={'menu__item' + (danger ? ' menu__item--danger' : '')} onClick={onSelect} disabled={disabled}>
      {children}
    </button>
  );
}
