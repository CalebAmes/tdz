// The theme of the app (shared/themes.ts). The server keeps the choice (Settings.theme) and writes it into the page it
// serves, <html data-theme="night-city" data-quiet>, so the first paint is right. From there it changes at once: here, when
// it is chosen (components/ThemeSetting.tsx), and in every other open tab through the settings (stores/settings.tsx).
//
// Zen mode has a look of its own, whatever the theme: both attributes are off while it is on. The icons stay the theme's.
import { useCallback, useSyncExternalStore } from 'react';
import { iconFolder, isThemeId, manifestPath, themeOf } from '../../../shared/themes.ts';
import type { Theme, ThemeId } from '../../../shared/themes.ts';
import { setFaviconTheme } from '../lib/favicon.ts';
import { plainWords } from '../lib/words.ts';
import { useZen } from './useZen.ts';

const root = document.documentElement;
const served = root.dataset['theme'];
let theme: ThemeId = isThemeId(served) ? served : 'original';
let covered = false;
setFaviconTheme(themeOf(theme));
const listeners = new Set<() => void>();

/** Puts the theme on <html>, or takes it off for zen mode (hooks/useZen.ts). */
export function putTheme(inZen = covered): void {
  covered = inZen;
  if (covered) {
    delete root.dataset['theme'];
    delete root.dataset['quiet'];
  } else {
    root.dataset['theme'] = theme;
    root.toggleAttribute('data-quiet', themeOf(theme).quiet);
  }
  // the browser's own bars, where they take the page's color
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg-0').trim());
}

export function showTheme(next: ThemeId): void {
  if (next === theme) return;
  theme = next;
  putTheme(); // first: the terminals and the city read their colors from the tokens
  setFaviconTheme(themeOf(next));
  // what "Add to Home Screen" takes from the page
  document.querySelector('link[rel="apple-touch-icon"]')?.setAttribute('href', iconFolder(next) + 'icon-180.png');
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', manifestPath(next));
  listeners.forEach((notify) => notify());
}

/** For code outside React; returns the way to stop. */
export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The app's theme, also while zen mode covers it. */
export const useTheme = (): Theme => themeOf(useSyncExternalStore(onThemeChange, () => theme));

/** For code outside React. */
export const shownTheme = (): ThemeId => theme;
/** For code outside React: what usePlain() says. */
export const isPlain = (): boolean => covered || themeOf(theme).quiet;

/** No characters, print details or capitals here: a quiet theme, or zen mode. */
export function usePlain(): boolean {
  const { quiet } = useTheme();
  return useZen() || quiet;
}

/** A quiet theme is what is on screen. */
export function useQuiet(): boolean {
  const { quiet } = useTheme();
  return !useZen() && quiet;
}

/** For labels written in capitals: as they are, or in sentence case in a quiet theme. */
export function useWords(): (text: string) => string {
  const quiet = useQuiet();
  return useCallback((text) => (quiet ? plainWords(text) : text), [quiet]);
}
