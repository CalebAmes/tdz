// Which agents the new-session sheet shows before "show all". A sheet that opens with twenty
// tiles pushes its own first step a long way down a phone's screen; a handful of the likeliest,
// a search box and a way to the rest keep it short.
import type { AbsPath, AgentSummary } from '../../../shared/api.ts';
import { hasLaunch } from './agents.ts';

type Pickable = Pick<AgentSummary, 'path' | 'liveSessions' | 'profileId' | 'command'>;

/**
 * At most `limit` of the agents, chosen by how likely they are to be wanted: the selected one,
 * those with a session running, those whose launch has been set (they were started before),
 * then the rest. They come back in the order they were given (the tree's), so a tile does not
 * change places when its agent starts or stops.
 */
export function firstPicks<T extends Pickable>(agents: readonly T[], selected: AbsPath | null, limit: number): T[] {
  const rank = (a: T) => (a.path === selected ? 0 : a.liveSessions > 0 ? 1 : hasLaunch(a) ? 2 : 3);
  return agents
    .map((agent, index) => ({ agent, index }))
    .sort((x, y) => rank(x.agent) - rank(y.agent) || x.index - y.index)
    .slice(0, Math.max(0, limit))
    .sort((x, y) => x.index - y.index)
    .map((x) => x.agent);
}
