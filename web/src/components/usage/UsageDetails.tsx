import { useEffect, useState } from 'react';
import type { Usage, UsageAccount, UsageLimit } from '../../../../shared/api.ts';
import { errorText, readUsage } from '../../api.ts';
import { formatAgo } from '../../format.ts';
import { useNow } from '../../hooks/useNow.ts';
import { creditsWords, isStale, limitTone, percentText, problemWords, resetWords, usedPercent } from '../../lib/usage.ts';
import { signInOf } from '../../lib/accounts.ts';
import { showAddAccount } from '../../stores/accounts.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useServerSettings } from '../../stores/settings.tsx';
import { receiveUsage } from '../../stores/usage.ts';
import { SignInButton } from '../accounts/SignInButton.tsx';
import { Button } from '../Button.tsx';
import { AtLimit } from './AtLimit.tsx';
import { UsageBar, UsageMark } from './UsageFigure.tsx';

/** Often enough for words that count minutes. */
export const USAGE_TICK_MS = 20_000;

function Limit({ limit, now }: { limit: UsageLimit; now: number }) {
  const percent = usedPercent(limit, now);
  const tone = limitTone(limit, now);
  return (
    <li className="ulimit">
      <span className="ulimit__name">{limit.name}</span>
      <span className="ulimit__reset">{resetWords(limit, now)}</span>
      <span className={'ulimit__percent mono unum unum--' + tone}>
        {percentText(percent)}
        {percent === null && <span className="sr-only">not known</span>}
      </span>
      <UsageBar percent={percent} tone={tone} />
    </li>
  );
}

function Account({ account, now, onLeave }: { account: UsageAccount; now: number; onLeave: () => void }) {
  const { reading } = account;
  const problem = problemWords(account);
  const signingIn = signInOf(useSessions().sessions, account.id);
  return (
    <section className={'uacc' + (reading && isStale(reading, now) ? ' is-stale' : '')} aria-label={account.name}>
      <header className="uacc__head">
        <UsageMark of={account} />
        <h3 className="uacc__name">{account.name}</h3>
        {reading?.plan && <span className="tag tag--dim">{reading.plan}</span>}
        <span className="uacc__at mono">{reading ? 'read ' + formatAgo(Date.parse(reading.at), now) : account.checking && !signingIn ? 'reading' : ''}</span>
      </header>
      {signingIn ? <p className="uacc__problem">Signing in.</p> : problem && <p className="uacc__problem">{problem}</p>}
      {account.cli === 'claude' && (signingIn || account.problem?.kind === 'signed-out') && (
        <div className="uacc__signin">
          <SignInButton account={account.id} signingIn={signingIn !== null} onLeave={onLeave} />
        </div>
      )}
      {reading && reading.limits.length > 0 && (
        <ul className="uacc__limits">
          {reading.limits.map((limit, i) => (
            <Limit key={i} limit={limit} now={now} />
          ))}
        </ul>
      )}
      {reading?.limits.length === 0 && <p className="uacc__problem">It reported no limits.</p>}
      {reading?.credits && <p className="uacc__credits">{creditsWords(reading.credits)}</p>}
    </section>
  );
}

/** Asks for fresh numbers when it appears; the button asks for all of them now. */
export function useUsageReader(): { refresh: () => void; failure: string | null } {
  const [failure, setFailure] = useState<string | null>(null);
  const read = (refresh: boolean) =>
    void readUsage(refresh).then(
      (usage) => {
        setFailure(null);
        receiveUsage(usage);
      },
      (err: unknown) => setFailure(errorText(err)),
    );
  useEffect(() => read(false), []);
  return { refresh: () => read(true), failure };
}

export function UsageHead({ onClose }: { onClose: () => void }) {
  return (
    <header className="upanel__head">
      <h2 className="upanel__title">Usage</h2>
      <span className="upanel__jp jp" aria-hidden="true">
        使用量
      </span>
      <button type="button" className="upanel__close" onClick={onClose} aria-label="Close">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
          <path d="M5 5l14 14M19 5L5 19" />
        </svg>
      </button>
    </header>
  );
}

/** Every limit of every account: what the desktop's panel and the phone's sheet both show. `onLeave`: something in it leads elsewhere. */
export function UsageDetails({ usage, onLeave }: { usage: Usage; onLeave: () => void }) {
  const now = useNow(USAGE_TICK_MS);
  return (
    <>
      {usage.fake && <p className="umadeup">Stand-in agents are on: these numbers are made up.</p>}
      {usage.accounts.map((account) => (
        <Account key={account.id} account={account} now={now} onLeave={onLeave} />
      ))}
    </>
  );
}

/** What sessions do at a limit, as long as nothing else was chosen for one; only for Claude Code. */
export function LimitDefaults({ usage }: { usage: Usage }) {
  const { settings } = useServerSettings();
  // (Claude Code may not be shown here, by choice: what is on can still be turned off)
  if (!usage.accounts.some(({ cli }) => cli === 'claude') && !settings?.autoSwitch && !settings?.autoContinue) return null;
  return (
    <div className="upanel__limit">
      <AtLimit />
    </div>
  );
}

export function UsageFoot({ usage, reader, onLeave }: { usage: Usage; reader: ReturnType<typeof useUsageReader>; onLeave: () => void }) {
  return (
    <>
      {reader.failure && (
        <p className="upanel__failure" role="status">
          {reader.failure}
        </p>
      )}
      <Button
        size="sm"
        className="upanel__add"
        onClick={() => {
          onLeave();
          showAddAccount(true);
        }}
      >
        + Add account
      </Button>
      <Button size="sm" className="upanel__refresh" busy={usage.accounts.some((account) => account.checking)} onClick={reader.refresh}>
        Refresh
      </Button>
    </>
  );
}
