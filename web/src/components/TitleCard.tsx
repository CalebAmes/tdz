import { useCallback, useEffect, useState } from 'react';
import { useFx } from '../hooks/useFx.tsx';
import { CAST } from './characters.ts';
import { Misprint } from './Misprint.tsx';
import { Sprite } from './Sprite.tsx';
import './TitleCard.css';

const SEEN_KEY = 'tdz.booted'; // sessionStorage: the intro plays once per visit
/** Countdown (3 × 180 ms) plus the title card; keep in step with the delays in TitleCard.css. */
const SHOW_MS = 1800;
const WIPE_MS = 320;
/** The cast arrives once the countdown is over (keep in step with --count x 3 in TitleCard.css), one every CAST_EVERY_MS. */
const CAST_FROM_MS = 540;
const CAST_EVERY_MS = 80;

function alreadySeen(): boolean {
  try {
    return sessionStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The opening: a film-leader countdown, then the title card with the cast arriving under it,
 * then a wipe to the app. Plays once
 * per visit, and only when the visit starts on the Zone: a link straight to a session (or any
 * other page) goes straight there. Any tap, click or key skips it. Never shown in calm mode.
 */
export function TitleCard() {
  const { calm } = useFx();
  const [phase, setPhase] = useState<'play' | 'out' | 'done'>(() => (calm || alreadySeen() || window.location.pathname !== '/' ? 'done' : 'play'));

  const finish = useCallback(() => {
    try {
      sessionStorage.setItem(SEEN_KEY, '1');
    } catch {
      // fine: it will just play again next load
    }
    setPhase((p) => (p === 'play' ? 'out' : p));
  }, []);

  useEffect(() => {
    if (phase === 'play') {
      const id = window.setTimeout(finish, SHOW_MS);
      window.addEventListener('keydown', finish);
      return () => {
        window.clearTimeout(id);
        window.removeEventListener('keydown', finish);
      };
    }
    if (phase === 'out') {
      const id = window.setTimeout(() => setPhase('done'), WIPE_MS);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [phase, finish]);

  if (phase === 'done' || calm) return null;
  return (
    <div className={'tcard regmarks' + (phase === 'out' ? ' tcard--out' : '')} onPointerDown={finish} role="presentation">
      <div className="tcard__leader" aria-hidden="true">
        <span className="tcard__count">3</span>
        <span className="tcard__count">2</span>
        <span className="tcard__count">1</span>
      </div>
      <div className="tcard__card">
        <p className="tcard__no">
          TDZ-01 <span className="tcard__sep">/</span> Night edition
        </p>
        <div className="tcard__mark">
          <span className="tcard__title">
            <Misprint text="TDZ" />
          </span>
          <p className="tcard__kicker" lang="ja">
            <span>テンポラル・</span>
            <span>デッド・ゾーン</span>
          </p>
        </div>
        <p className="tcard__sub">Temporal Dead Zone</p>
        {/* the cast turns up, one after the other, each with its own arrival */}
        <div className="tcard__cast" aria-hidden="true">
          {CAST.map((c, i) => (
            <Sprite key={c.sprite} character={c.sprite} state="starting" scale={2} delayMs={CAST_FROM_MS + i * CAST_EVERY_MS} />
          ))}
        </div>
      </div>
      <p className="tcard__skip">tap to skip</p>
    </div>
  );
}
