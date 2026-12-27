// The weather over the city. It rains on some nights, and then all night: weather, not a dice
// roll on every page. The person can also fix it (System page); that choice is kept per device.

export type Weather = 'clear' | 'rain';
export type WeatherChoice = 'auto' | Weather;

export const WEATHER_KEY = 'tdz.weather';
/** About one night in this many is wet. */
const RAIN_EVERY = 4;
const DAY_MS = 86_400_000;

/** The number of the night a moment belongs to: nights change at noon local time, not at midnight. */
export function nightOf(date: Date): number {
  const localMs = date.getTime() - date.getTimezoneOffset() * 60_000;
  return Math.floor((localMs - DAY_MS / 2) / DAY_MS);
}

/** The weather on the night of `date`, unless the person chose one. */
export function weatherOn(date: Date, choice: WeatherChoice): Weather {
  if (choice !== 'auto') return choice;
  // a small integer hash, so wet nights do not come every fourth day like clockwork
  let h = Math.imul(nightOf(date) ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) % RAIN_EVERY === 0 ? 'rain' : 'clear';
}

export function parseChoice(stored: string | null): WeatherChoice {
  return stored === 'rain' || stored === 'clear' ? stored : 'auto';
}
