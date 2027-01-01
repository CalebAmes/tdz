// Zen mode: only the sessions, in a quiet look of its own. The state is one attribute, <html data-zen="theme">,
// which swaps the design tokens (tokens.css, zen-themes.css) and the few shapes that differ (zen.css). It is
// remembered on this device; a tab keeps its own state until it is loaded again, so turning it on in one
// does not take another away from what is being written there.
import { useCallback, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { askBeforeLeaving } from '../components/editor/useUnsavedGuard.ts';
import { readDevicePref, writeDevicePref } from '../lib/devicePrefs.ts';
import { ZEN_QUERY, ZEN_THEMES, zenOn, zenPlace, zenTheme } from '../lib/zen.ts';
import type { ZenTheme } from '../lib/zen.ts';
import { useMediaQuery } from './useMediaQuery.ts';

const offered = window.matchMedia(ZEN_QUERY);
let choice = readDevicePref('tdz.zen');
let theme = zenTheme(readDevicePref('tdz.zen.theme'));
/** The one looked at in the picker. */
let preview: ZenTheme | null = null;
const shownTheme = (): ZenTheme => preview ?? theme ?? ZEN_THEMES[0].id;
const listeners = new Set<() => void>();

export const isZen = () => zenOn(choice, offered.matches);

/** Puts the state on <html>. Called before the first paint (main.tsx), and with every change. */
export function applyZen(): void {
  const root = document.documentElement;
  if (isZen()) root.dataset['zen'] = shownTheme();
  else delete root.dataset['zen'];
  // the browser's own bars, where they take the page's color
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg-0').trim());
}

function changed() {
  applyZen(); // first: the terminals read their colors from the tokens
  listeners.forEach((notify) => notify());
}
offered.addEventListener('change', changed); // (a tablet that is given a trackpad)
// The theme, unlike the mode, is the same in every tab.
window.addEventListener('storage', (event) => {
  if (event.key !== 'tdz.zen.theme') return;
  theme = zenTheme(event.newValue);
  preview = null;
  changed();
});

/** For code outside React; returns the way to stop. */
export function onZenChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useZen = (): boolean => useSyncExternalStore(onZenChange, isZen);
/** The theme on screen. */
export const useZenTheme = (): ZenTheme => useSyncExternalStore(onZenChange, shownTheme);
/** Zen mode is on and no theme was ever picked on this device: it asks (components/zen/ZenPicker.tsx). */
export const useZenPicking = (): boolean => useSyncExternalStore(onZenChange, () => isZen() && theme === null);
export function previewZenTheme(next: ZenTheme): void {
  if (next === shownTheme()) return;
  preview = next;
  changed();
}
export function chooseZenTheme(next: ZenTheme): void {
  theme = next;
  preview = null;
  writeDevicePref('tdz.zen.theme', next);
  changed();
}
export const useZenOffered = (): boolean => useMediaQuery(ZEN_QUERY);

let lastSession: string | null = null;
/** App.tsx says which session is open: zen mode goes back to it from any other page. */
export function noteSession(id: string | null): void {
  lastSession = id;
}
/** Where an address leads in zen mode, or null (lib/zen.ts). */
export const placeInZen = (pathname: string): string | null => zenPlace(pathname, lastSession);

/** The focus goes to the terminal on screen, if there is one. */
const focusTerminal = () => document.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus();

/** The choice in the picker, which goes away with it. */
export function pickZenTheme(next: ZenTheme): void {
  crossFade(() => {
    flushSync(() => chooseZenTheme(next));
    focusTerminal();
  });
}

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
        preview = null;
        writeDevicePref('tdz.zen', choice);
        changed();
      });
      // The other look's own entrances would play over the fade: they are over at once.
      for (const animation of document.getAnimations()) if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish();
      // pressed with the keyboard, the button is gone now and would leave the focus nowhere
      if (document.activeElement === document.body) focusTerminal();
    });
  }, [navigate]);
}
