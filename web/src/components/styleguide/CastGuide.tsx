import { AgentTag } from '../AgentTag.tsx';
import { CAST } from '../characters.ts';
import { Panel } from '../Panel.tsx';
import { Sprite } from '../Sprite.tsx';
import type { SpriteState } from '../Sprite.tsx';

const STATES: { state: SpriteState; when: string }[] = [
  { state: 'starting', when: 'arriving' },
  { state: 'idle', when: 'idle' },
  { state: 'working', when: 'busy' },
  { state: 'waiting', when: 'needs you' },
  { state: 'done', when: 'done, stopped' },
  { state: 'dead', when: 'failed, killed, lost' },
];

/** The cast: who stands in for which kind of session, in every state a session can be in. */
export function CastGuide() {
  return (
    <Panel title="The cast" jp="登場人物" accent="red" className="sg__wide">
      <div className="cast">
        {CAST.map((c) => (
          <section key={c.sprite} className="cast__member">
            <header className="cast__who">
              <h3 className="cast__name">
                {c.name}
                <span className="jp" lang="ja">
                  {c.jp}
                </span>
              </h3>
              <AgentTag agent={c.kind} />
              <p className="cast__tell">{c.tell}</p>
            </header>
            <div className="cast__states">
              {STATES.map(({ state, when }) => (
                <figure key={state} className="cast__cell">
                  <Sprite character={c.sprite} state={state} scale={2} label={c.name + ', ' + when} />
                  <figcaption>{when}</figcaption>
                </figure>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="sys__note mono">
        28×28 px each, drawn as text grids in web/sprites/ (one file per character, one shared palette) and shown here at 2×. A glance should tell the kind by the outline alone. "arriving" plays once
        when a session appears; the motion guide below can replay it.
      </p>
    </Panel>
  );
}
