import { useEffect } from 'react';

/** A visual viewport this much shorter than the layout viewport means an on-screen keyboard. */
const KEYBOARD_MIN_PX = 60;

/**
 * Keeps CSS variables on <html> in step with the visual viewport:
 *   --vv-h       its height in px
 *   --vv-top     its offset from the top of the layout viewport
 *   --kb-inset   how much of the layout viewport the on-screen keyboard covers (0 without one)
 * and sets data-keyboard="open" on <html> while a keyboard is up.
 * iOS does not shrink the page when the on-screen keyboard opens; it only shrinks (and may
 * scroll) the visual viewport. A full-screen view positioned with these variables ends exactly
 * at the top edge of the keyboard. Without the API the variables stay unset and the CSS falls
 * back to 100dvh.
 */
export function useVisualViewportVars(active: boolean): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const root = document.documentElement;
    const apply = () => {
      const inset = window.innerHeight - viewport.height;
      const keyboard = inset >= KEYBOARD_MIN_PX;
      root.style.setProperty('--vv-h', viewport.height + 'px');
      root.style.setProperty('--vv-top', viewport.offsetTop + 'px');
      root.style.setProperty('--kb-inset', (keyboard ? inset : 0) + 'px');
      if (keyboard) root.dataset['keyboard'] = 'open';
      else delete root.dataset['keyboard'];
    };
    apply();
    viewport.addEventListener('resize', apply);
    viewport.addEventListener('scroll', apply);
    return () => {
      viewport.removeEventListener('resize', apply);
      viewport.removeEventListener('scroll', apply);
      root.style.removeProperty('--vv-h');
      root.style.removeProperty('--vv-top');
      root.style.removeProperty('--kb-inset');
      delete root.dataset['keyboard'];
    };
  }, [active]);
}

/**
 * A full-screen view that must not move: no pinch-zoom of the page (the terminal has its own
 * pinch, for the font size) and no rubber-banding of the page behind it. Zoom is refused in
 * the viewport tag for browsers that honour it, and with Safari's gesture events for iOS, which
 * ignores the tag. Everything is put back when the view goes, so other pages zoom as usual.
 */
export function useLockedPage(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const original = meta?.content;
    if (meta && original !== undefined) meta.content = original + ', maximum-scale=1, user-scalable=no';
    const refuse = (event: Event) => event.preventDefault();
    document.addEventListener('gesturestart', refuse);
    root.classList.add('page-locked');
    return () => {
      if (meta && original !== undefined) meta.content = original;
      document.removeEventListener('gesturestart', refuse);
      root.classList.remove('page-locked');
    };
  }, [active]);
}
