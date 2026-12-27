// "From an agent" in the new-session sheet: the agents as tiles, grouped under their root. Once
// there are more than a handful the list is folded to the likeliest few, with a search box and
// "show all": the sheet's own steps must not start two screens down on a phone.
import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { AbsPath, AgentRoot, AgentSummary } from '../../../../shared/api.ts';
import { firstPicks } from '../../lib/agentPicks.ts';
import { filterAgents, hasLaunch } from '../../lib/agents.ts';
import { AgentTag } from '../AgentTag.tsx';
import { Button } from '../Button.tsx';
import { TextField } from '../TextField.tsx';
import '../new-session/NewSession.css';

/** Above this many agents the tiles get a search box, and the list is folded. */
const SEARCH_FROM = 8;
/** How many tiles a folded list shows: three rows on a phone, six on the narrowest. */
const FOLDED = 6;

export type AgentPickerProps = {
  roots: AgentRoot[];
  agents: AgentSummary[];
  selected: AbsPath | null;
  onPick: (agent: AgentSummary) => void;
};

export function AgentPicker({ roots, agents, selected, onPick }: AgentPickerProps) {
  const [query, setQuery] = useState('');
  const [unfolded, setUnfolded] = useState(false);
  // hidden agents stay off the sheet like they stay off the Agents page
  const listed = agents.filter((a) => !a.hidden || a.path === selected);
  // a search looks through all of them; so does "show all"
  const folded = !unfolded && query.trim() === '' && listed.length > SEARCH_FROM;
  const shown = folded ? firstPicks(listed, selected, FOLDED) : filterAgents(listed, query);
  const groups = roots.map((root) => ({ root, agents: shown.filter((a) => a.rootId === root.id) })).filter((g) => g.agents.length > 0);

  return (
    <div className="agent-picker">
      {listed.length > SEARCH_FROM && <TextField label="Find an agent" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="name, folder or note" autoComplete="off" autoCapitalize="off" spellCheck={false} />}
      {groups.map(({ root, agents: mine }) => (
        <div key={root.id} className="agent-picker__group">
          {roots.length > 1 && <span className="agent-picker__root mono">{root.display}</span>}
          <div className="profiles" role="radiogroup" aria-label={'Agents in ' + root.label}>
            {mine.map((a) => (
              <button key={a.path} type="button" role="radio" aria-checked={a.path === selected} className={'profile agent-' + a.kind + ' agent-pick' + (a.path === selected ? ' is-selected' : '')} style={{ '--agent-color': a.color } as CSSProperties} onClick={() => onPick(a)} title={a.display}>
                <span className="profile__name">{a.name}</span>
                <span className="agent-pick__row">
                  {hasLaunch(a) && <AgentTag agent={a.kind} />}
                  <span className="profile__cmd mono">{a.relPath === '' ? 'root' : a.relPath + '/'}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
      {groups.length === 0 && <p className="dim">No agent matches.</p>}
      {folded && (
        <Button size="sm" className="agent-picker__all" onClick={() => setUnfolded(true)}>
          Show all {listed.length} agents
        </Button>
      )}
    </div>
  );
}
