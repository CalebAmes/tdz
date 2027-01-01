import type { ReactNode, RefObject } from 'react';
import '@xterm/xterm/css/xterm.css';
import { usePlain } from '../../hooks/useTheme.ts';
import { useZen } from '../../hooks/useZen.ts';
import { plainWords } from '../../lib/words.ts';
import { Misprint } from '../Misprint.tsx';
import { Sprite } from '../Sprite.tsx';
import type { SpriteName } from '../Sprite.tsx';
import type { TermState } from './attach.ts';
import './Terminal.css';

export type TerminalPaneProps = {
  /** The element the terminal is put into (useAttachedTerminal.ts). */
  boxRef: RefObject<HTMLDivElement | null>;
  state: TermState | null;
  /** Claude is being closed and opened again in this account: what shows is neither the old one nor the new one. */
  switchingTo?: string | null;
  onTakeOver: () => void;
  /** Scrolled up into the scrollback: the way back down to the live screen. */
  onJumpToBottom: () => void;
  /** The session is no longer in the server's list (deleted on another device): say so instead of showing its remains. */
  deleted?: boolean;
  /** Shown when the server does not know the session (a way back, usually). */
  missingAction?: ReactNode;
  /** The session's character, for the veils; the house cat while the session is unknown. */
  character?: SpriteName;
};

/** The terminal's screen area: the box xterm lies in plus everything that can lie over it. */
export function TerminalPane({ boxRef, state, switchingTo = null, onTakeOver, onJumpToBottom, deleted = false, missingAction, character }: TerminalPaneProps) {
  const link = deleted ? 'unknown-session' : (state?.link ?? 'connecting');
  const gone = link === 'unknown-session' || link === 'refused';
  const stale = !gone && state?.stale === true;
  const following = state !== null && state.following && !gone;
  const zen = useZen(); // what is wrong is one plain line there
  const plain = usePlain();
  const say = (words: string) => (plain ? plainWords(words) : words);

  return (
    <>
      {/* A bar of its own rather than an overlay: wherever it lay on the screen it would hide something. */}
      {following && (
        <button type="button" className="term__chip" onClick={onTakeOver} title="Resize this session's terminal to fit this screen" aria-label={'Sized by another device, ' + state.cols + ' by ' + state.rows + '. Take over: resize the terminal to fit this screen'}>
          <span className="term__chip-what">
            Sized by another device
            <span className="term__chip-dims mono">
              {state.cols}×{state.rows}
            </span>
          </span>
          <span className="term__chip-act">Take over</span>
        </button>
      )}
      <div className={'term' + (stale ? ' term--stale' : '')}>
        <div className="term__box" ref={boxRef} />

        {stale && (
          <p className="term__stale" role="status">
            {state.unsent ? 'Reconnecting · what you typed was not sent' : 'Reconnecting · last screen, not live'}
          </p>
        )}

        {state?.scrolledUp && !gone && (
          <button type="button" className="term__jump" onClick={onJumpToBottom} onMouseDown={(event) => event.preventDefault()} tabIndex={-1} aria-label="Jump to the latest output">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
              <path d="M12 5v13M6 12l6 6 6-6" />
            </svg>
            <span>Latest</span>
          </button>
        )}

        {state?.error && !gone && (
          <p className="term__error mono" role="alert">
            {state.error}
          </p>
        )}

        {!gone && !stale && link === 'reconnecting' && (
          <div className="term__veil term__veil--lost" role="status">
            <Sprite character={character} state="waiting" scale={3} />
            <strong className="term__veil-title">
              {plain ? 'Reconnecting' : <Misprint text="RECONNECTING" />}
            </strong>
            {!zen && (
              <>
                <span className="jp">再接続中</span>
                <span className="term__veil-note">The link to the server dropped. The session keeps running; the screen comes back by itself.</span>
              </>
            )}
          </div>
        )}
        {switchingTo !== null && !gone && link !== 'reconnecting' && (
          <div className="term__veil term__veil--lost" role="status">
            <Sprite character={character} state="working" scale={3} />
            <strong className="term__veil-title">{plain ? 'Switching to ' + switchingTo : 'SWITCHING'}</strong>
            {!zen && <span className="term__veil-note">Claude closes and opens again on {switchingTo}.</span>}
          </div>
        )}
        {switchingTo === null && !gone && !stale && link !== 'reconnecting' && !state?.synced && (
          <div className="term__veil term__veil--opening" role="status">
            <span className={'term__veil-title' + (zen ? '' : ' cursor')}>{plain ? 'Opening' : 'ATTACHING'}</span>
          </div>
        )}
        {gone && (
          <div className="term__veil term__veil--gone" role="alert">
            <Sprite character={character} state="dead" scale={3} />
            <strong className="term__veil-title">{say(link === 'refused' ? 'ATTACH REFUSED' : 'NO SUCH SESSION')}</strong>
            <span className="term__veil-note">
              {link === 'refused' ? 'The server did not accept this terminal connection.' : 'It may have been deleted on another device.'}
            </span>
            {missingAction}
          </div>
        )}
      </div>
    </>
  );
}
