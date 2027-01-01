import { useCallback, useSyncExternalStore } from 'react';
import { useTheme } from './useTheme.ts';
import { WEATHER_KEY, parseChoice, weatherOn } from '../components/city/weather.ts';
import type { Weather, WeatherChoice } from '../components/city/weather.ts';

// Every sky on the page follows the same choice: a change is announced to all of them.
const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener); // changed in another tab
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}
function stored(): WeatherChoice {
  try {
    return parseChoice(localStorage.getItem(WEATHER_KEY));
  } catch {
    return 'auto'; // storage blocked
  }
}

/** The weather over the city tonight, the person's choice behind it, and the way to change that choice. A quiet theme's night is always clear. */
export function useWeather(): { weather: Weather; choice: WeatherChoice; choose: (choice: WeatherChoice) => void } {
  const choice = useSyncExternalStore(subscribe, stored);
  const choose = useCallback((next: WeatherChoice) => {
    try {
      if (next === 'auto') localStorage.removeItem(WEATHER_KEY);
      else localStorage.setItem(WEATHER_KEY, next);
    } catch {
      return; // cannot be kept, so it does not apply either: every sky reads the stored choice
    }
    for (const listener of listeners) listener();
  }, []);
  const { quiet } = useTheme();
  return { weather: quiet ? 'clear' : weatherOn(new Date(), choice), choice, choose };
}
