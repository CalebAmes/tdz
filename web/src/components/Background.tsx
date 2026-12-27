import { NightSky } from './NightSky.tsx';
import './Background.css';

export type BackgroundProps = {
  /** draw the city at the top of the page (the Zone has its own, inside its title card) */
  city: boolean;
  /** Something opaque covers the whole window (the phone's full-screen terminal): stop drawing. */
  covered?: boolean;
};

/**
 * Behind every page: film grain over the window and, at the top of the page, the distant city
 * (NightSky). It scrolls away with the page, so lists and terminals further down sit on plain ink.
 */
export function Background({ city, covered = false }: BackgroundProps) {
  return (
    <>
      {city && <NightSky className="bg" covered={covered} />}
      <div className="grain" aria-hidden="true" />
    </>
  );
}
