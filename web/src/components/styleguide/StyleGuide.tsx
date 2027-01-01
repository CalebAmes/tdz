import { useState } from 'react';
import { SAMPLE_SESSIONS } from '../../mock.ts';
import { Button } from '../Button.tsx';
import { Misprint } from '../Misprint.tsx';
import { Panel } from '../Panel.tsx';
import type { Accent } from '../Panel.tsx';
import { SessionCard } from '../SessionCard.tsx';
import { StatusLight } from '../StatusLight.tsx';
import type { LightState } from '../StatusLight.tsx';
import { TextField } from '../TextField.tsx';
import { Toggle } from '../Toggle.tsx';
import { useQuiet, useTheme } from '../../hooks/useTheme.ts';
import { CastGuide } from './CastGuide.tsx';
import { MotionGuide } from './MotionGuide.tsx';
import './StyleGuide.css';

type Swatch = { token: string; name: string; use: string };

const INKS: Swatch[] = [
  { token: '--bg-0', name: 'ink', use: 'page, terminal' },
  { token: '--bg-1', name: 'ink 1', use: 'bars, wells' },
  { token: '--bg-2', name: 'ink 2', use: 'panels, cards' },
  { token: '--bg-3', name: 'ink 3', use: 'pressed' },
  { token: '--line-bright', name: 'rule', use: 'borders' },
  { token: '--text', name: 'bone', use: 'reading' },
  { token: '--text-dim', name: 'bone dim', use: 'secondary' },
  { token: '--text-faint', name: 'bone faint', use: 'labels' },
];
const COLOURS: Swatch[] = [
  { token: '--red', name: 'signal red', use: 'identity, primary, dead' },
  { token: '--crimson', name: 'crimson', use: 'plates, stripes' },
  { token: '--pink', name: 'hot pink', use: 'second accent' },
  { token: '--rose', name: 'dusty rose', use: 'quiet accent' },
  { token: '--amber', name: 'sodium', use: 'needs you, warnings' },
  { token: '--jade', name: 'signal green', use: 'running' },
  { token: '--steel', name: 'steel', use: 'haze, idle' },
];
const CITY: Swatch[] = [
  { token: '--city-layer-0', name: 'far', use: 'haze layer' },
  { token: '--city-layer-1', name: 'middle', use: 'skyline' },
  { token: '--city-layer-2', name: 'near', use: 'skyline' },
  { token: '--city-layer-3', name: 'nearest', use: 'skyline' },
  { token: '--city-window-warm', name: 'window', use: 'sodium lit' },
  { token: '--city-window-bone', name: 'window', use: 'paper lit' },
  { token: '--city-window-cold', name: 'window', use: 'fluorescent' },
  { token: '--city-beacon', name: 'beacon', use: 'warning light' },
  { token: '--city-moon', name: 'moon', use: 'behind it all' },
];

const LIGHTS: LightState[] = ['busy', 'idle', 'waiting', 'turn', 'quiet', 'dead', 'offline'];
const ACCENTS: Accent[] = ['red', 'pink', 'amber', 'jade', 'steel', 'bone'];

function Swatches({ items }: { items: Swatch[] }) {
  const quiet = useQuiet(); // the names are of the original's colors
  return (
    <ul className="swatches">
      {items.map((s) => (
        <li key={s.token} className="swatch">
          <span className="swatch__chip" style={{ background: 'var(' + s.token + ')' }} />
          {!quiet && <span className="swatch__name">{s.name}</span>}
          <code className="swatch__token">{s.token}</code>
          <span className="swatch__use">{s.use}</span>
        </li>
      ))}
    </ul>
  );
}

/** Every token and component in one place, with live samples: the reference for anyone adding a page. */
export function StyleGuide() {
  const [pressed, setPressed] = useState(true);
  const [text, setText] = useState('');
  const { quiet, city } = useTheme();
  return (
    <>
      <h2 className="section-title">
        <span>Style guide</span>
        <span className="jp">スタイルガイド</span>
      </h2>

      <div className="sg">
        <Panel title="Ink & paper" jp="墨と紙" accent="bone" className="sg__wide">
          <Swatches items={INKS} />
        </Panel>

        <Panel title="Color" jp="色" className="sg__wide">
          <Swatches items={COLOURS} />
          <p className="sys__note mono">flat, like print: color marks small points and edges, never glows. Every text color is ≥ 4.5:1 on a panel.</p>
        </Panel>

        {!quiet && (
          <Panel title="Type" jp="書体" accent="pink" className="sg__wide">
            <div className="types">
              <div className="type-row">
                <span className="type-row__meta mono">display · Anton · caps, one weight</span>
                <span className="type-hero">
                  <Misprint text="Zone 07" />
                </span>
              </div>
              <div className="type-row">
                <span className="type-row__meta mono">h1 / h2 / h3 · Anton</span>
                <h1>Agents in the zone</h1>
                <h2>Session control</h2>
                <h3>Last output</h3>
              </div>
              <div className="type-row">
                <span className="type-row__meta mono">label · Barlow Condensed 700 · buttons, tabs, states</span>
                <p className="type-label">Running · Quiet 7m · Exit 137 · New session</p>
              </div>
              <div className="type-row">
                <span className="type-row__meta mono">body · IBM Plex Sans Condensed 400</span>
                <p>Agents sit in the zone, declared but not yet called. Pick one, give it a folder and a job, and check back from your phone.</p>
                <p className="dim" style={{ fontSize: 'var(--fs-small)' }}>
                  Small, dim: secondary notes and hints read like this.
                </p>
              </div>
              <div className="type-row">
                <span className="type-row__meta mono">mono · JetBrains Mono</span>
                <p className="mono">$ claude --resume 0x7F3A &nbsp;# 0O 1lI {'{}'} =&gt; !==</p>
              </div>
              <div className="type-row">
                <span className="type-row__meta mono">jp display · Dela Gothic One (kana) / jp label · the system's gothic</span>
                <p className="type-jp" lang="ja">
                  テンポラル・デッド・ゾーン
                </p>
                <p className="jp" lang="ja">
                  ゾーン · セッション · エージェント · 待機中
                </p>
              </div>
            </div>
          </Panel>
        )}

        {!quiet && (
          <Panel title="Print details" jp="印刷" accent="red" className="sg__wide">
            <div className="sg__print">
              <figure className="sg__sample">
                <div className="hazard" />
                <div className="hazard hazard--amber" />
                <figcaption className="mono">.hazard · caution stripes</figcaption>
              </figure>
              <figure className="sg__sample">
                <div className="sg__regbox regmarks" />
                <figcaption className="mono">.regmarks · registration marks</figcaption>
              </figure>
              <figure className="sg__sample">
                <div className="sg__tone" />
                <figcaption className="mono">--screentone · in currentColor</figcaption>
              </figure>
              <figure className="sg__sample">
                <span className="sg__misprint">
                  <Misprint text="Misprint" />
                </span>
                <figcaption className="mono">Misprint · red plate off register</figcaption>
              </figure>
            </div>
          </Panel>
        )}

        {city && (
          <Panel title="The city" jp="夜の街" accent="steel" className="sg__wide">
            <Swatches items={CITY} />
            <ul className="lamps">
              <li className="lamps__lamp lamps__lamp--busy">a session at work</li>
              <li className="lamps__lamp lamps__lamp--idle">a session sitting idle</li>
              <li className="lamps__lamp lamps__lamp--waiting">a session that says it needs you (it blinks)</li>
              <li className="lamps__lamp lamps__lamp--turn">a session that finished its turn</li>
            </ul>
            <p className="sys__note mono">
              drawn by components/city/ from a fixed seed: never repeats, same skyline every visit. One small lamp on a rooftop per running session, in the colour of its state; it flickers on when the
              session starts and out when it ends. Now and then an aircraft, a train behind the near buildings, cars on the highway; rain on about one night in four (or as chosen above). 15 fps, a still
              frame in calm mode, stops when hidden or covered.
            </p>
          </Panel>
        )}

        <Panel title="Buttons" jp="ボタン" accent="red">
          <div className="sg__row">
            <Button variant="primary">Attach</Button>
            <Button variant="ghost">Rename</Button>
            <Button variant="danger">Kill</Button>
          </div>
          <div className="sg__row">
            <Button variant="primary" pressed={pressed} onClick={() => setPressed(!pressed)}>
              {pressed ? 'Pressed' : 'Press me'}
            </Button>
            <Button variant="ghost" pressed>
              Pressed
            </Button>
            <Button variant="danger" pressed>
              Pressed
            </Button>
          </div>
          <div className="sg__row">
            <Button variant="primary" disabled>
              Disabled
            </Button>
            <Button variant="ghost" disabled>
              Disabled
            </Button>
            <Button variant="danger" disabled>
              Disabled
            </Button>
          </div>
          <div className="sg__row">
            <Button variant="primary" busy>
              Busy
            </Button>
            <Button variant="ghost" busy>
              Busy
            </Button>
            <Button variant="danger" busy>
              Busy
            </Button>
          </div>
          <div className="sg__row">
            <Button variant="primary" size="sm">
              Small
            </Button>
            <Button variant="ghost" size="sm">
              Small
            </Button>
            <Button variant="danger" size="sm">
              Small
            </Button>
          </div>
        </Panel>

        <Panel title="Inputs" jp="入力" accent="jade">
          <div className="sg__stack accent-jade">
            <TextField label="Session name" prefix=">" placeholder="refactor-auth" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} />
            <TextField label="Location" prefix="~/" defaultValue="code/neon-market" hint="Folder the agent starts in." />
            <TextField label="Port" defaultValue="99999" error="Must be between 1 and 65535." inputMode="numeric" />
            <TextField label="Locked" defaultValue="read only" disabled />
            <Toggle checked={pressed} onChange={setPressed} label="Toggle" hint="Same switch as calm mode." />
          </div>
        </Panel>

        <Panel title="Status lights" jp="状態" accent="amber">
          <ul className="lights">
            {LIGHTS.map((s) => (
              <li key={s}>
                <StatusLight state={s} label jp />
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Panels" jp="パネル" accent="bone">
          <div className="sg__panels">
            {ACCENTS.map((a) => (
              <Panel key={a} title={a} accent={a}>
                <span className="dim">accent=&quot;{a}&quot;</span>
              </Panel>
            ))}
          </div>
        </Panel>

        <Panel title="Session cards" jp="カード" accent="jade" className="sg__wide">
          <div className="sg__cards">
            {SAMPLE_SESSIONS.map((s) => (
              <SessionCard key={s.id} session={s} sample />
            ))}
          </div>
          <p className="sys__note mono">sample data · one card per look a session has: busy, needs you (the agent said so), your turn (it finished its turn), quiet (only a guess that it waits), a window onto a tmux session (STOP only detaches), detached from tmux (still running there), starting, done, stopped (you asked), killed, failed. A shell never turns "quiet": it stays idle. The small marks are the session's git branch (a dot: uncommitted changes; WT: a worktree of its own) and TMUX.</p>
        </Panel>

        {!quiet && <CastGuide />}
        {!quiet && <MotionGuide />}
      </div>
    </>
  );
}
