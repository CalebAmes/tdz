import { useEffect, useState } from 'react';
import type { Usage, UsageAccount, UsageLimit } from '../../../../shared/api.ts';
import { errorText, readUsage } from '../../api.ts';
import { formatAgo } from '../../format.ts';
import { useNow } from '../../hooks/useNow.ts';
import { creditsWords, isStale, limitTone, percentText, problemWords, resetWords, usedPercent } from '../../lib/usage.ts';
import { receiveUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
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

function Account({ account, now }: { account: UsageAccount; now: number }) {
  const { reading } = account;
  const problem = problemWords(account);
  return (
    <section className={'uacc' + (reading && isStale(reading, now) ? ' is-stale' : '')} aria-label={account.name}>
      <header className="uacc__head">
        <UsageMark cli={account.cli} />
        <h3 className="uacc__name">{account.name}</h3>
        {reading?.plan && <span className="tag tag--dim">{reading.plan}</span>}
        <span className="uacc__at mono">{reading ? 'read ' + formatAgo(Date.parse(reading.at), now) : account.checking ? 'reading' : ''}</span>
      </header>
      {problem && <p className="uacc__problem">{problem}</p>}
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

/** Every limit of every account: what the desktop's panel and the phone's sheet both show. */
export function UsageDetails({ usage }: { usage: Usage }) {
  const now = useNow(USAGE_TICK_MS);
  return (
    <>
      {usage.fake && <p className="umadeup">Stand-in agents are on: these numbers are made up.</p>}
      {usage.accounts.map((account) => (
        <Account key={account.id} account={account} now={now} />
      ))}
    </>
  );
}

export function UsageFoot({ usage, reader }: { usage: Usage; reader: ReturnType<typeof useUsageReader> }) {
  return (
    <>
      {reader.failure && (
        <p className="upanel__failure" role="status">
          {reader.failure}
        </p>
      )}
      <Button size="sm" className="upanel__refresh" busy={usage.accounts.some((account) => account.checking)} onClick={reader.refresh}>
        Refresh
      </Button>
    </>
  );
}
