import { useRef, useState } from 'react';
import { useFlip } from '../../hooks/useFlip.ts';
import { useFx } from '../../hooks/useFx.tsx';
import { useLingering } from '../../hooks/useLingering.ts';
import { Button } from '../Button.tsx';
import { CAST } from '../characters.ts';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { EmptyState } from '../EmptyState.tsx';
import { Panel } from '../Panel.tsx';
import { LEAVE_MS } from '../sessionLook.ts';
import { Sprite } from '../Sprite.tsx';
import { useToast } from '../Toaster.tsx';

const TILES = ['A-01', 'B-02', 'C-03', 'D-04', 'E-05'];
const WIPES = [
  { tone: 'waiting', label: 'needs you' },
  { tone: 'dead', label: 'died' },
  { tone: 'busy', label: 'moving again' },
] as const;

/** Ink wipe: the pass of colour a session card gets when its state changes in a way worth the eye. */
function WipeSample() {
  const [wipe, setWipe] = useState<{ n: number; tone: (typeof WIPES)[number]['tone'] }>({ n: 0, tone: 'waiting' });
  return (
    <figure className="motion__sample">
      <div className={'motion__card motion__card--' + wipe.tone}>
        {wipe.n > 0 && <span key={wipe.n} className="inkwipe" aria-hidden="true" />}
        <span className="mono">a card whose state just changed</span>
      </div>
      <div className="sg__row">
        {WIPES.map((w) => (
          <Button key={w.tone} size="sm" onClick={() => setWipe({ n: wipe.n + 1, tone: w.tone })}>
            {w.label}
          </Button>
        ))}
      </div>
      <figcaption className="mono">.inkwipe · state change worth the eye (not busy ⇄ idle)</figcaption>
    </figure>
  );
}

/** A list whose items leave by being wiped off, and whose rest steps into the gap. */
function ListSample() {
  const { calm } = useFx();
  const [tiles, setTiles] = useState(TILES);
  const list = useRef<HTMLUListElement>(null);
  const shown = useLingering(tiles, (t) => t, LEAVE_MS, !calm);
  useFlip(list, shown.map((e) => e.key).join(' '), !calm);
  return (
    <figure className="motion__sample">
      <ul className="motion__tiles" ref={list}>
        {shown.map(({ key, leaving }) => (
          <li key={key} data-flip={key} className={'motion__tile mono' + (leaving ? ' is-leaving' : '')}>
            {key}
          </li>
        ))}
      </ul>
      <div className="sg__row">
        <Button size="sm" onClick={() => setTiles(tiles.slice(1))} disabled={tiles.length === 0}>
          Remove first
        </Button>
        <Button size="sm" onClick={() => setTiles([...tiles.slice(1), ...tiles.slice(0, 1)])} disabled={tiles.length < 2}>
          Reorder
        </Button>
        <Button size="sm" onClick={() => setTiles(TILES)}>
          Reset
        </Button>
      </div>
      <figcaption className="mono">useLingering + .is-leaving · useFlip: leave, then close the gap in steps</figcaption>
    </figure>
  );
}

/** The arrival every character plays once when its session appears. */
function ArrivalSample() {
  const [round, setRound] = useState(0);
  return (
    <figure className="motion__sample">
      <div className="motion__arrivals" key={round}>
        {CAST.map((c) => (
          <Sprite key={c.sprite} character={c.sprite} state="starting" scale={2} />
        ))}
      </div>
      <div className="sg__row">
        <Button size="sm" onClick={() => setRound(round + 1)}>
          Replay
        </Button>
      </div>
      <figcaption className="mono">sprite "starting" · plays once, holds the last frame</figcaption>
    </figure>
  );
}

/** Buttons that say "still working", toasts, a dialog. */
function FeedbackSample() {
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  function work() {
    setBusy(true);
    window.setTimeout(() => setBusy(false), 2200);
  }
  return (
    <figure className="motion__sample">
      <div className="sg__row">
        <Button variant="primary" size="sm" busy={busy} onClick={work}>
          Restart
        </Button>
        <Button size="sm" onClick={() => notify('A sample note: this is what a message from the app looks like.', 'info')}>
          Toast
        </Button>
        <Button size="sm" variant="danger" onClick={() => notify('A sample error: the server said no, and this is why.')}>
          Error toast
        </Button>
        <Button size="sm" onClick={() => setAsking(true)}>
          Dialog
        </Button>
      </div>
      <figcaption className="mono">busy button · toast with its fuse · dialog laid on and lifted off · press Tab for the focus ring</figcaption>
      {asking && (
        <ConfirmDialog title="A sample dialog" confirmLabel="Fine" onCancel={() => setAsking(false)} onConfirm={() => setAsking(false)}>
          <p>Dismiss it with Esc, the cross or a click outside to see it leave.</p>
        </ConfirmDialog>
      )}
    </figure>
  );
}

/**
 * The motion samples. Everything here obeys the FX switch: in calm mode the samples change
 * state without moving, which is exactly what the rest of the app does.
 */
export function MotionGuide() {
  return (
    <Panel title="Motion" jp="動き" accent="pink" className="sg__wide">
      <div className="motion">
        <WipeSample />
        <ListSample />
        <ArrivalSample />
        <FeedbackSample />
        <figure className="motion__sample">
          <div className="skeleton motion__skeleton" />
          <figcaption className="mono">.skeleton · something is being read (a still tone in calm mode)</figcaption>
        </figure>
        <figure className="motion__sample">
          <EmptyState title="Nothing here" jp="空" size="slim">
            What an empty list says instead of being a blank box.
          </EmptyState>
          <figcaption className="mono">EmptyState · the "nothing here" moment</figcaption>
        </figure>
      </div>
      <p className="sys__note mono">
        on twos: a few held steps, never a glide · arrive by being wiped or printed into place · nothing glows or bounces · all of it only under [data-fx='full'] (effects.css)
      </p>
    </Panel>
  );
}
