import type { Session } from '../../../../shared/api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { colorStyle } from '../../lib/accounts.ts';
import { buttonLook, usageOffer } from '../../lib/sessionUsage.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useUsage } from '../../stores/usage.ts';
import '../AgentTag.css'; // the agent-* colors
import { ClockIcon } from '../clock/ClockMark.tsx';
import './SessionUsage.css';

/** Often enough for a time that comes near. */
const TICK_MS = 5000;

/** How much is used, around the account's color: what is left of the button where there is no room for a name. */
function Ring({ percent }: { percent: number | null }) {
  return (
    <svg className="susage__ring" viewBox="0 0 20 20" width="20" height="20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" opacity="0.2" />
      {percent !== null && percent > 0 && <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" pathLength="100" strokeDasharray={`${Math.min(100, percent)} 100`} transform="rotate(-90 10 10)" />}
      <circle className="susage__core" cx="10" cy="10" r="3.25" />
    </svg>
  );
}

/**
 * The session's account in its header: its name over a line that fills with what is used of the limit, and beside it when the session
 * goes on. Everything about account and usage is behind it (SessionUsageDialog.tsx).
 */
export function SessionUsageButton({ session, onPress }: { session: Session; onPress: () => void }) {
  const accounts = useAccounts();
  const usage = useUsage();
  const now = useNow(TICK_MS);
  const offer = usageOffer(session, accounts);
  if (offer === null) return null;
  const account = accounts.find(({ id }) => id === session.account);
  const { percent, tone, beside, words } = buttonLook(session, account, usage?.accounts.find(({ id }) => id === session.account)?.reading ?? null, now);
  return (
    <button type="button" className={`susage susage--${tone} agent-${account?.cli ?? 'custom'}`} style={colorStyle(account?.color ?? null)} title={words} aria-label={words} aria-haspopup="dialog" disabled={session.switching?.phase === 'switching'} onClick={onPress}>
      {account ? (
        <>
          <Ring percent={percent} />
          <span className="susage__main">
            <span className="susage__dot" />
            <span className="susage__name">{account.name}</span>
            <span className="susage__line">{percent !== null && percent > 0 && <span style={{ width: Math.min(100, percent) + '%' }} />}</span>
          </span>
        </>
      ) : (
        <ClockIcon size={16} />
      )}
      {beside && <span className={'susage__beside susage__beside--' + beside.tone}>{beside.text}</span>}
    </button>
  );
}
