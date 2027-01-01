// Zen mode: only the sessions, in a quiet look of its own. The state is one attribute, <html data-zen>,
// which swaps the design tokens (tokens.css) and the few shapes that differ (zen.css). It is
// remembered on this device; a tab keeps its own state until it is loaded again, so turning it on in one
// does not take another away from what is being written there.
import { useCallback, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { askBeforeLeaving } from '../components/editor/useUnsavedGuard.ts';
import { readDevicePref, writeDevicePref } from '../lib/devicePrefs.ts';
import { ZEN_QUERY, zenOn, zenPlace } from '../lib/zen.ts';
import { useMediaQuery } from './useMediaQuery.ts';

const offered = window.matchMedia(ZEN_QUERY);
let choice = readDevicePref('tdz.zen');
const listeners = new Set<() => void>();

export const isZen = () => zenOn(choice, offered.matches);

/** Puts the state on <html>. Called before the first paint (main.tsx), and with every change. */
export function applyZen(): void {
  const root = document.documentElement;
  root.toggleAttribute('data-zen', isZen());
  // the browser's own bars, where they take the page's color
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg-0').trim());
}

function changed() {
  applyZen(); // first: the terminals read their colors from the tokens
  listeners.forEach((notify) => notify());
}
offered.addEventListener('change', changed); // (a tablet that is given a trackpad)

/** For code outside React; returns the way to stop. */
export function onZenChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useZen = (): boolean => useSyncExternalStore(onZenChange, isZen);
export const useZenOffered = (): boolean => useMediaQuery(ZEN_QUERY);

let lastSession: string | null = null;
/** App.tsx says which session is open: zen mode goes back to it from any other page. */
export function noteSession(id: string | null): void {
  lastSession = id;
}
/** Where an address leads in zen mode, or null (lib/zen.ts). */
export const placeInZen = (pathname: string): string | null => zenPlace(pathname, lastSession);

/** One cross-fade between the two looks, where the browser can and motion is wanted. */
function crossFade(change: () => void) {
  if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return change();
  document.startViewTransition(change).ready.catch(() => {}); // (skipped, in a hidden tab or by the next one: the change is made all the same)
}

/** Turns zen mode on or off. From another page, on goes to the sessions; off stays where it is. */
export function useToggleZen(): () => void {
  const navigate = useNavigate();
  return useCallback(() => {
    const place = isZen() ? null : placeInZen(window.location.pathname);
    if (place !== null && askBeforeLeaving(place)) return;
    crossFade(() => {
      flushSync(() => {
        if (place !== null) navigate(place);
        choice = isZen() ? null : '1';
        writeDevicePref('tdz.zen', choice);
        changed();
      });
      // The other look's own entrances would play over the fade: they are over at once.
      for (const animation of document.getAnimations()) if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
      // pressed with the keyboard, the button is gone now and would leave the focus nowhere
      if (document.activeElement === document.body) document.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus();
    });
  }, [navigate]);
}
