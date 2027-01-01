import { useEffect, useRef } from 'react';
import { useCitySignals } from '../hooks/useCitySignals.ts';
import { useFx } from '../hooks/useFx.tsx';
import { useTheme } from '../hooks/useTheme.ts';
import { useWeather } from '../hooks/useWeather.ts';
import { NightCity } from './city/NightCity.ts';
import './NightSky.css';

/**
 * The city is animated like the rest: in held steps. While something quick crosses it (cars on
 * the highway, a train, rain) it is drawn "on twos", 12 times a second; when only the slow
 * things move (the drift of the skyline, beacons, windows, an aircraft) half as often is
 * enough. Between frames the page is left asleep (a timer, then one animation frame) rather
 * than woken sixty times a second only to find it is not time yet.
 */
const QUICK_MS = 1000 / 12;
const SLOW_MS = 1000 / 6;
/** The animation frame that follows the timer comes up to one screen refresh later; the timer is set that much short. */
const LEAD_MS = 8;

export type NightSkyProps = {
  /** positions the box: the page-top background or the Zone's title card */
  className: string;
  /** Something opaque covers it (the phone's full-screen terminal): stop drawing. */
  covered?: boolean;
};

/**
 * The distant city at night: sky, moon and glow in CSS, the skyline on a canvas
 * (city/NightCity.ts). The horizon sits at 1/1.3 of the box's height (NightCity's
 * CANVAS_PER_HORIZON); everything else is laid out from the box. It shows what the app is
 * doing: a lamp on a rooftop for every running session. Calm mode shows a still frame.
 * Drawing stops while the tab is hidden, the box is out of sight, or it is covered.
 */
export function NightSky({ className, covered = false }: NightSkyProps) {
  const { calm } = useFx();
  const { weather } = useWeather();
  const { id: theme } = useTheme(); // another one: the city is drawn again, in its colors
  const signals = useCitySignals();
  const ref = useRef<HTMLCanvasElement>(null);
  const city = useRef<NightCity | null>(null);
  // what the next city (after calm is switched, or the cover lifts) starts with
  const latest = useRef({ signals, weather });
  latest.current = { signals, weather };

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || covered) return;
    let made: NightCity;
    try {
      made = new NightCity(canvas);
    } catch {
      return; // no canvas support: the CSS sky alone is fine
    }
    city.current = made;
    made.setSignals(latest.current.signals);
    made.setRain(latest.current.weather === 'rain');
    let raf = 0;
    let timer = 0;
    let onScreen = true;

    function frame(now: number) {
      raf = 0;
      const quick = made.draw(now, true); // time since the page loaded: the city carries on where it was after a pause
      timer = window.setTimeout(next, (quick ? QUICK_MS : SLOW_MS) - LEAD_MS);
    }
    function next() {
      timer = 0;
      raf = requestAnimationFrame(frame);
    }
    function start() {
      if (!raf && !timer && !document.hidden && onScreen) next();
    }
    function stop() {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      raf = 0;
      timer = 0;
    }
    function onVisibility() {
      if (document.hidden) stop();
      else start();
    }

    // scrolled out of sight: stop; back in sight: carry on
    // (several changes can arrive in one call, oldest first: only the newest says where it is now)
    const seen = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1]?.isIntersecting ?? true;
      if (onScreen) start();
      else stop();
    });
    // the box follows the window, the horizon token and the title card's size
    const sized = new ResizeObserver(() => {
      if (made.resize() && calm) made.draw(performance.now(), false);
    });

    made.resize();
    if (calm) {
      made.draw(performance.now(), false); // a still frame, not nothing
    } else {
      start();
      document.addEventListener('visibilitychange', onVisibility);
      seen.observe(canvas);
    }
    sized.observe(canvas);
    return () => {
      stop();
      seen.disconnect();
      sized.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      city.current = null;
    };
  }, [calm, covered, theme]);

  // The sessions or the weather changed: tell the city; a still frame is drawn again to show it.
  useEffect(() => {
    const current = city.current;
    if (!current) return;
    current.setSignals(signals);
    current.setRain(weather === 'rain');
    if (calm) current.draw(performance.now(), false);
  }, [signals, weather, calm]);

  return (
    <div className={'sky ' + className + (weather === 'rain' ? ' sky--rain' : '')} aria-hidden="true">
      <div className="sky__moon" />
      <canvas ref={ref} className="sky__city" />
    </div>
  );
}
