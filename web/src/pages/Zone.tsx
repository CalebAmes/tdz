import { useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useEndedFold } from '../hooks/useEndedFold.ts';
import { useFlip } from '../hooks/useFlip.ts';
import { useFx } from '../hooks/useFx.tsx';
import { useQuiet, useTheme, useWords } from '../hooks/useTheme.ts';
import { useIsDesktop } from '../hooks/useMediaQuery.ts';
import { useLingering } from '../hooks/useLingering.ts';
import { useServerLink } from '../hooks/useServerLink.ts';
import { useNewSessionLink } from '../hooks/useNewSessionLink.ts';
import { useNow } from '../hooks/useNow.ts';
import { attentionCounts, attentionSummary, deriveDisplay, isEnded, sortSessions } from '../lib/sessionState.ts';
import { useSessions } from '../stores/sessions.tsx';
import { formatDuration } from '../format.ts';
import { Button } from '../components/Button.tsx';
import { EndedFold } from '../components/EndedFold.tsx';
import { LinkNotice } from '../components/LinkNotice.tsx';
import { Misprint } from '../components/Misprint.tsx';
import { NightSky } from '../components/NightSky.tsx';
import { PageHead } from '../components/PageHead.tsx';
import { Panel } from '../components/Panel.tsx';
import { SessionCard } from '../components/SessionCard.tsx';
import { LEAVE_MS } from '../components/sessionLook.ts';
import { Sprite } from '../components/Sprite.tsx';
import { StatusLight } from '../components/StatusLight.tsx';
import { TmuxSessions } from '../components/tmux/TmuxSessions.tsx';
import './Zone.css';

/**
 * How big the title card is: `empty` (nothing running yet) is a tall window onto the city with
 * the invitation to start in it; `compact` (sessions exist) is a strip, so the cards get the
 * screen; `full` is in between, while the list is loading or cannot be loaded.
 */
type HeroSize = 'empty' | 'full' | 'compact';

/**
 * The title card: a framed window onto the city with the wordmark, a katakana line, a catalogue
 * number and Zoneko on a rooftop printed over it.
 */
function Hero({ size }: { size: HeroSize }) {
  const openNew = useNewSessionLink();
  return (
    <section className={'hero regmarks hero--' + size}>
      <NightSky className="hero__city" />
      <div className="hero__text">
        <p className="hero__no" aria-hidden="true">
          TDZ-01 <span className="hero__no-sep">/</span> Night edition
        </p>
        <div className="hero__mark">
          <h1 className="hero__title">
            <Misprint text="TDZ" />
          </h1>
          {/* set vertically, in two columns read right to left */}
          <p className="hero__kicker" lang="ja">
            <span>テンポラル・</span>
            <span>デッド・ゾーン</span>
          </p>
        </div>
        <div className="hero__sub">Temporal Dead Zone</div>
        <p className="hero__tag mono">
          <span className="cursor">agents wait here until called</span>
        </p>
      </div>
      {size === 'empty' && (
        <div className="hero__call">
          <h2 className="hero__call-title">The zone is quiet</h2>
          <p className="hero__call-text">No agents are running. Pick a profile and a folder, and Zoneko will keep an eye on it for you.</p>
          <Button variant="primary" onClick={() => openNew()}>
            + New session
          </Button>
        </div>
      )}
      <div className="hero__mascot">
        <Sprite state="idle" scale={5} label="Zoneko, the TDZ mascot" className="hero__sprite" />
        <div className="hero__roof" aria-hidden="true" />
        <div className="hero__plate">
          Zoneko <span className="jp">ゾーン猫</span>
        </div>
      </div>
      <div className="hero__rule hazard" aria-hidden="true" />
    </section>
  );
}

/** A quiet theme's city is behind the page, as on every other (Background.tsx): here are only the words over it. */
function QuietHead({ empty }: { empty: boolean }) {
  const openNew = useNewSessionLink();
  const { city } = useTheme();
  if (!empty) return <PageHead title="Zone" jp="ゾーン" no="TDZ-01" />;
  return (
    <section className={'zone__empty' + (city ? ' zone__empty--city' : '')}>
      <h1>Nothing is running</h1>
      <p className="dim">Pick a profile and a folder, and an agent starts there.</p>
      <Button variant="primary" onClick={() => openNew()}>
        + New session
      </Button>
    </section>
  );
}

function LinkPanel() {
  const words = useWords();
  const link = useServerLink();
  const now = useNow(1000);
  const h = link.status === 'online' ? link.health : null;
  const offline = link.status === 'offline';
  const uptime = h && link.at ? formatDuration(h.uptime + (now - link.at) / 1000) : '--:--:--';
  return (
    <Panel
      className={'linkp' + (offline ? ' linkp--offline' : '')}
      accent={offline ? 'red' : 'steel'}
      title="Link"
      jp="リンク"
      actions={
        link.status === 'online' ? (
          <StatusLight state="busy" label="ONLINE" />
        ) : offline ? (
          <StatusLight state="dead" label="NO SIGNAL" jp={false} />
        ) : (
          <StatusLight state="idle" label="LINKING" />
        )
      }
    >
      {offline && (
        <div className="linkp__nosignal">
          <p>
            <strong>{words('NO SIGNAL')}</strong> <span className="jp">信号なし</span>
          </p>
          <p className="dim">The TDZ server is not answering. Trying again every 5 seconds.</p>
        </div>
      )}
      <dl className="readouts">
        <div>
          <dt>Host</dt>
          <dd>{h ? h.hostname : '--'}</dd>
        </div>
        <div>
          <dt>Platform</dt>
          <dd>{h ? h.platform : '--'}</dd>
        </div>
        <div>
          <dt>Node</dt>
          <dd>{h ? h.node : '--'}</dd>
        </div>
        <div>
          <dt>Uptime</dt>
          <dd>{uptime}</dd>
        </div>
        <div>
          <dt>TDZ</dt>
          <dd>{h ? 'v' + h.version : '--'}</dd>
        </div>
      </dl>
    </Panel>
  );
}

const isLive = (s: { status: string }) => s.status === 'running' || s.status === 'starting';

/**
 * The session cards (the invitation to start the first one is in the hero): the live ones and those
 * that run on in tmux, then `between` (the machine's tmux sessions), then the ended ones, folded to a line.
 */
function SessionsSection({ between }: { between: ReactNode }) {
  const { sessions, link } = useSessions();
  const openNew = useNewSessionLink();
  const words = useWords();
  const now = useNow(1000);
  const sorted = useMemo(() => sortSessions(sessions), [sessions]);
  // while the server is unreachable nobody can say which sessions need the person or are sitting quiet
  const known = link !== 'offline';
  const said = attentionSummary(attentionCounts(known ? sorted : []));
  const quiet = known ? sorted.filter((s) => deriveDisplay(s, now).state === 'waiting').length : 0;
  const live = sorted.filter(isLive).length;
  // a deleted session's card inks out where it stood, then the others step into the gap
  const { calm } = useFx();
  const cards = useRef<HTMLDivElement>(null);
  const shown = useLingering(sorted, (s) => s.id, LEAVE_MS, !calm);
  const fold = useEndedFold();
  const liveCards = shown.filter((e) => !isEnded(e.item));
  const endedCards = shown.filter((e) => isEnded(e.item));
  useFlip(cards, (fold.open ? shown : liveCards).map((e) => e.key).join(' '), !calm);

  return (
    <section className="zone__sessions">
      <div className="zone__bar">
        <h2 className="section-title">
          <span>Sessions</span>
          <span className="jp">セッション</span>
          {sorted.length > 0 && <span className="tag tag--dim">{live} live</span>}
          {said.needsYou && <span className="tag zone__needs">{words(said.needsYou)}</span>}
          {said.yourTurn && <span className="tag zone__turn">{words(said.yourTurn)}</span>}
          {quiet > 0 && <span className="tag tag--dim">{quiet} quiet</span>}
        </h2>
        {sorted.length > 0 && (
          <Button variant="primary" onClick={() => openNew()} className="zone__new">
            + New session
          </Button>
        )}
      </div>
      <LinkNotice />

      {shown.length > 0 ? (
        <div className="zone__decks" ref={cards}>
          {liveCards.length > 0 && (
            <div className="zone__cards">
              {liveCards.map(({ key, item, leaving }, i) => (
                <SessionCard key={key} session={item} index={i} leaving={leaving} />
              ))}
            </div>
          )}
          {between}
          {endedCards.length > 0 && (
            <EndedFold ended={endedCards.map((e) => e.item)} open={fold.open} onToggle={fold.toggle}>
              {fold.open && (
                <div className="zone__cards">
                  {endedCards.map(({ key, item, leaving }, i) => (
                    <SessionCard key={key} session={item} index={i} leaving={leaving} />
                  ))}
                </div>
              )}
            </EndedFold>
          )}
        </div>
      ) : link === 'offline' ? (
        <p className="zone__loading mono dim">no signal: the session list could not be loaded</p>
      ) : (
        // not loaded yet: the places the cards will take, in screentone
        <div className="zone__cards" role="status" aria-label="Reading the session list">
          <div className="skeleton scard-skeleton" />
          <div className="skeleton scard-skeleton" />
        </div>
      )}
      {shown.length === 0 && between}
    </section>
  );
}

export function Zone() {
  const { sessions, loaded } = useSessions();
  const size: HeroSize = sessions.length > 0 ? 'compact' : loaded ? 'empty' : 'full';
  const desktop = useIsDesktop();
  const quiet = useQuiet();
  // a phone has no room for a second deck of cards: there the tmux sessions are rows, as on the Sessions page
  const tmux = <TmuxSessions shape={desktop ? 'cards' : 'rows'} />;
  return (
    <>
      {quiet ? <QuietHead empty={size === 'empty'} /> : <Hero size={size} />}
      {size === 'empty' ? (
        <>
          <LinkNotice />
          {tmux}
        </>
      ) : (
        <SessionsSection between={tmux} />
      )}
      <LinkPanel />
    </>
  );
}
