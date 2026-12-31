import type { UsageCli } from '../../../../shared/api.ts';
import type { UsageSummary, UsageTone } from '../../lib/usage.ts';
import '../AgentTag.css'; // the agent-* colours
import './Usage.css';

/** A CLI's colour, as a small block. */
export const UsageMark = ({ cli }: { cli: UsageCli }) => <span className={'umark agent-' + cli} aria-hidden="true" />;

/** How full a limit is. Not known: an empty track with broken edges, so it does not look like zero. */
export function UsageBar({ percent, tone }: { percent: number | null; tone: UsageTone }) {
  return (
    <span className={'ubar ubar--' + tone + (percent === null ? ' ubar--unknown' : '')} aria-hidden="true">
      {percent !== null && percent > 0 && <span className="ubar__fill" style={{ width: Math.min(100, percent) + '%' }} />}
    </span>
  );
}

/** The mark and the percent, for places with room for nothing else. */
export function UsageFigure({ summary: s }: { summary: UsageSummary }) {
  return (
    <span className={'ufig mono' + (s.stale ? ' is-stale' : '')}>
      <UsageMark cli={s.cli} />
      <span className={'unum unum--' + s.tone}>{s.figure}</span>
    </span>
  );
}
