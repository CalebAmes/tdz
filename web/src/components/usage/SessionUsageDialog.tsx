// Everything about a session's account and usage in one dialog: the account it is in and the move to another, what happens at a
// limit, and a message for later.
import { useEffect, useState } from 'react';
import type { Account, Session, SwitchCheck, UsageAccount, UsageLimit } from '../../../../shared/api.ts';
import { cancelClock, errorText, getSwitchCheck } from '../../api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { useSessionActions } from '../../hooks/useSessionActions.ts';
import { accountsOf, colorStyle, looksLikeSameLogin } from '../../lib/accounts.ts';
import { takesClock } from '../../lib/clock.ts';
import { limitLabel, limitNews, mainLimits, usageOffer } from '../../lib/sessionUsage.ts';
import { shortProblem, switchLine, switchOffer } from '../../lib/switching.ts';
import { isStale, limitTone, percentText, resetWords, summaryOf, usedPercent } from '../../lib/usage.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { useUsage } from '../../stores/usage.ts';
import { Button } from '../Button.tsx';
import { SendLater } from '../clock/SendLater.tsx';
import { Modal } from '../Modal.tsx';
import { useToast } from '../Toaster.tsx';
import { AtLimit } from './AtLimit.tsx';
import { useUsageReader } from './UsageDetails.tsx';
import { UsageBar } from './UsageFigure.tsx';
import './SessionUsageDialog.css';

/** A turn may end, and a first message be sent, while the dialog is open. */
const CHECK_MS = 2000;
const TICK_MS = 5000;

/** What the server says about switching this session, asked again while it is open; nothing is asked when there is nowhere to go. */
function useSwitchCheck(sessionId: string, wanted: boolean): { check: SwitchCheck | null; error: string | null } {
  const [answer, setAnswer] = useState<{ check: SwitchCheck | null; error: string | null }>({ check: null, error: null });
  useEffect(() => {
    if (!wanted) return;
    const gone = new AbortController();
    let timer = 0;
    const ask = () =>
      getSwitchCheck(sessionId, gone.signal)
        .then((check) => setAnswer({ check, error: null }))
        .catch((err: unknown) => {
          if (!gone.signal.aborted) setAnswer((before) => (before.check ? before : { check: null, error: errorText(err) }));
        })
        .finally(() => {
          if (!gone.signal.aborted) timer = window.setTimeout(ask, CHECK_MS);
        });
    void ask();
    return () => {
      gone.abort();
      window.clearTimeout(timer);
    };
  }, [sessionId, wanted]);
  return answer;
}

function Limit({ limit, now }: { limit: UsageLimit; now: number }) {
  const percent = usedPercent(limit, now);
  const tone = limitTone(limit, now);
  return (
    <span className="sacc__limit">
      <span className="sacc__what">{limitLabel(limit)}</span>
      <UsageBar percent={percent} tone={tone} />
      <span className={'sacc__percent unum unum--' + tone}>{percentText(percent)}</span>
      <span className="sacc__reset">{resetWords(limit, now)}</span>
    </span>
  );
}

/** One account with what it has used. Its tile is pressed to go there, and the one the session is in to stay. */
function AccountRow({ account, usage, isCurrent, isChosen, note, now, onChoose }: { account: Account; usage: UsageAccount | undefined; isCurrent: boolean; isChosen: boolean; note: { text: string; off?: boolean } | null; now: number; /** absent: there is nothing to choose */ onChoose?: () => void }) {
  const reading = usage?.reading ?? null;
  const className = `sacc agent-${account.cli}` + (isChosen ? ' is-chosen' : '') + (reading && isStale(reading, now) ? ' is-stale' : '');
  const inside = (
    <>
      <span className="sacc__head">
        <span className="sacc__dot" />
        <span className="sacc__name">{account.name}</span>
        {onChoose && (note?.text || isCurrent) && <span className={'sacc__note' + (note?.text && !note.off ? ' sacc__note--warn' : '')}>{note?.text || 'Current'}</span>}
        {onChoose && (
          <svg className="sacc__tick" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
            {isChosen && <path d="M3 8.5l3.2 3.2L13 5" />}
          </svg>
        )}
      </span>
      {reading && mainLimits(reading, now).map((limit, i) => <Limit key={i} limit={limit} now={now} />)}
      {usage && (reading === null || reading.limits.length === 0) && <span className="sacc__none">{summaryOf(usage, now).note}</span>}
    </>
  );
  const style = colorStyle(account.color);
  return onChoose ? (
    <button type="button" role="radio" aria-checked={isChosen} disabled={note?.off && !isCurrent} className={className} style={style} onClick={onChoose}>
      {inside}
    </button>
  ) : (
    <div className={className + ' sacc--only'} style={style}>
      {inside}
    </div>
  );
}

/** The account the session is in, and the way to another: nothing is chosen until one is pressed. */
function Accounts({ session, onDone }: { session: Session; onDone: () => void }) {
  const accounts = useAccounts();
  const usage = useUsage();
  const actions = useSessionActions();
  const now = useNow(TICK_MS);
  const canSwitch = switchOffer(session, accounts) === 'yes';
  const { check, error } = useSwitchCheck(session.id, canSwitch);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const current = accounts.find(({ id }) => id === session.account);
  if (!current) return null;
  const others = canSwitch ? accountsOf(accounts, 'claude').filter(({ id }) => id !== current.id) : [];
  const usageOf = (id: string) => usage?.accounts.find((account) => account.id === id);
  function noteOf({ id }: Account): { text: string; off?: boolean } | null {
    const problem = check?.accounts.find((account) => account.id === id)?.problem;
    if (problem) return { text: shortProblem(problem), off: true };
    if (check === null || check.problem !== null) return { text: '', off: true };
    const [here, there] = [usageOf(current!.id)?.reading, usageOf(id)?.reading];
    return here && there && looksLikeSameLogin(here, there) ? { text: 'Same login' } : null;
  }
  const target = others.find((account) => account.id === picked && !noteOf(account)?.off) ?? null;
  const problem = check?.problem ? shortProblem(check.problem) : error;

  async function go(when: 'turn-end' | 'now') {
    if (!target) return;
    setBusy(true);
    if (await actions.switchTo(session.id, target.id, when)) onDone();
    else setBusy(false);
  }
  return (
    <section className="sud__accounts" aria-label="Account">
      <div className="sud__list" {...(others.length > 0 && { role: 'radiogroup', 'aria-label': 'Account' })}>
        <AccountRow account={current} usage={usageOf(current.id)} isCurrent isChosen={target === null} note={null} now={now} onChoose={others.length > 0 ? () => setPicked(null) : undefined} />
        {others.map((account) => (
          <AccountRow key={account.id} account={account} usage={usageOf(account.id)} isCurrent={false} isChosen={account === target} note={noteOf(account)} now={now} onChoose={() => setPicked(account.id)} />
        ))}
      </div>
      {others.length > 0 && problem && (
        <p className="sud__problem" role="status">
          {"Can't switch: "}
          {problem}
        </p>
      )}
      {target && check && (
        <div className="sud__switch">
          <p>{switchLine(check)}</p>
          <span className="sud__acts">
            {check.working && (
              <Button size="sm" variant="danger" onClick={() => void go('now')} disabled={busy}>
                Now
              </Button>
            )}
            <Button size="sm" variant="primary" onClick={() => void go(check.working ? 'turn-end' : 'now')} disabled={busy}>
              {check.working ? 'After this turn' : 'Switch'}
            </Button>
          </span>
        </div>
      )}
    </section>
  );
}

/** What is happening at this session's limit, in a line each. */
function News({ session }: { session: Session }) {
  const accounts = useAccounts();
  const { upsert } = useSessions();
  const notify = useToast();
  const now = useNow(TICK_MS);
  const news = limitNews(session, (id) => accounts.find((account) => account.id === id)?.name ?? 'another account', now);
  if (news.length === 0) return null;
  return (
    <ul className="sud__news">
      {news.map(({ key, text, warn, off }) => (
        <li key={key} className={warn ? 'is-warn' : undefined}>
          <span>{text}</span>
          {off && (
            <button type="button" className="sud__off" onClick={() => void cancelClock(session.id).then(upsert, (err: unknown) => notify(errorText(err)))}>
              {off}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function SessionUsageDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  useUsageReader();
  const accounts = useAccounts();
  const offer = usageOffer(session, accounts);
  const isClaude = accounts.find(({ id }) => id === session.account)?.cli === 'claude';
  // (it ended, or is opened again, while the dialog is open)
  const sendsLater = session.clock !== null || takesClock(session);
  return (
    <Modal title={offer === 'later' ? 'Send later' : 'Account'} accent="amber" onClose={onClose}>
      <div className="sud">
        {offer === 'account' && <Accounts session={session} onDone={onClose} />}
        {isClaude && (
          <AtLimit session={session}>
            <News session={session} />
          </AtLimit>
        )}
        {sendsLater && (isClaude || offer === 'later') && <SendLater session={session} alone={offer === 'later'} onDone={onClose} />}
      </div>
    </Modal>
  );
}
