import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useQuiet } from '../../hooks/useTheme.ts';
import type { KbSource } from '../../../../shared/api.ts';
import { formatAgo } from '../../format.ts';
import { archiveSourcePath } from '../../lib/kb.ts';
import { useAgentAt } from '../../stores/agents.tsx';
import { AgentName } from '../agents/AgentName.tsx';
import './SourceCard.css';

export type SourceCardProps = {
  source: KbSource;
  now: number;
  /** Stand-alone folders can be forgotten; the others belong to their agent folder. */
  onForget?: () => void;
};

/**
 * One knowledge base on the Archive's front page: its name, whose it is, where the folder is, how
 * many documents it holds and when one last changed. The whole card opens it.
 */
export function SourceCard({ source, now, onForget }: SourceCardProps) {
  // an agent's knowledge base wears the agent's colour; the shared ones the app's red; loose folders steel
  const agent = useAgentAt(source.scope === 'agent' ? source.owner : null);
  const quiet = useQuiet();
  const style = agent ? ({ '--kb-color': agent.color } as CSSProperties) : undefined;
  const changed = source.updatedMs > 0 ? 'changed ' + formatAgo(source.updatedMs, now) : 'nothing written yet';

  return (
    <article className={'kbcard kbcard--' + source.scope} style={style}>
      <div className="kbcard__body">
        <h3 className="kbcard__title">
          <Link to={archiveSourcePath(source.id)} className="kbcard__open">
            {source.label}
          </Link>
        </h3>
        <p className="kbcard__whose">
          {source.scope === 'root' && <span className="tag">shared by every agent</span>}
          {source.scope === 'agent' && source.owner && <AgentName path={source.owner} name={source.ownerName ?? source.label} className="kbcard__agent" />}
          {source.scope === 'standalone' && <span className="tag tag--dim">folder</span>}
        </p>
        <p className="kbcard__path mono" title={source.dir}>
          {source.display}
        </p>
        <p className="kbcard__changed mono">{changed}</p>
      </div>
      <div className="kbcard__side">
        <p className="kbcard__count" aria-label={source.docs + (source.docs === 1 ? ' document' : ' documents')}>
          <span className="kbcard__n">{quiet ? source.docs : String(source.docs).padStart(2, '0')}</span>
          <span className="kbcard__unit">{source.docs === 1 ? 'doc' : 'docs'}</span>
        </p>
        {onForget && (
          <button type="button" className="kbcard__forget" onClick={onForget} title="Take this folder off the list. The files stay where they are.">
            Forget
          </button>
        )}
      </div>
    </article>
  );
}
