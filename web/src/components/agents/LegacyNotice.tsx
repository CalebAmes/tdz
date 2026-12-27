// Shown only while links made by the earlier "zone" version of TDZ still exist on this machine:
// says how many, offers to put everything back, and then shows exactly what was done — and where
// edits made inside the old folder are, so they can be copied over by hand. A link TDZ could not
// undo (what it displaced is gone) is left in place and said so; the person can have that link
// removed anyway, one by one, after a confirmation.
import { useEffect, useState } from 'react';
import type { AbsPath, LegacyRestoreReport, LegacyZone } from '../../../../shared/api.ts';
import { errorText, getLegacyZone, restoreLegacyZone } from '../../api.ts';
import { displayPath } from '../../lib/sessionState.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { Button } from '../Button.tsx';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import './LegacyNotice.css';

const HOW: Record<LegacyZone['links'][number]['how'], string> = {
  linked: 'a link TDZ added',
  adopted: 'your file, moved into the old folder and linked back',
  replaced: 'your file, set aside for a link',
};

export function LegacyNotice({ onRestored }: { /** the links are gone: lists that showed them should be read again */ onRestored: () => void }) {
  const { home } = useSessions();
  const [legacy, setLegacy] = useState<LegacyZone | null>(null);
  const [report, setReport] = useState<LegacyRestoreReport | null>(null);
  /** Links still on disk after the last attempt: the ones that could not be put back. */
  const [left, setLeft] = useState<ReadonlySet<AbsPath>>(new Set());
  /** The leftover link the person asked to remove anyway, while the confirmation is open. */
  const [removing, setRemoving] = useState<LegacyRestoreReport['problems'][number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listed, setListed] = useState(false);

  useEffect(() => {
    const aborter = new AbortController();
    getLegacyZone(aborter.signal)
      .then(setLegacy)
      .catch(() => {
        // no notice rather than a second error line: the page itself reports an unreachable server
      });
    return () => aborter.abort();
  }, []);

  if (!legacy) return null;
  const show = (path: string) => displayPath(path, home);

  /** One attempt: everything, or everything plus removing the named leftover links. The reports of all attempts add up;
   *  the problems are those of the latest one. */
  async function restore(removeAnyway: AbsPath[] = []) {
    setBusy(true);
    setError(null);
    try {
      const next = await restoreLegacyZone(removeAnyway);
      setReport((prev) => ({
        restored: [...new Set([...(prev?.restored ?? []), ...next.restored])],
        removed: [...new Set([...(prev?.removed ?? []), ...next.removed])],
        problems: next.problems,
      }));
      // what the server still lists is what it left in place
      const still = await getLegacyZone().catch(() => null);
      setLeft(new Set(still?.links.map((l) => l.at) ?? []));
      onRestored();
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  }

  const edited = legacy.edited.length > 0 && (
    <div className="legacy__edited">
      <p>
        <strong>Edits made in the old folder stay there.</strong> These files in {show(legacy.zonePath)} differ from what TDZ first put there; copy over by hand what you want to keep:
      </p>
      <ul className="mono">
        {legacy.edited.map((e) => (
          <li key={e.path}>{e.display}</li>
        ))}
      </ul>
    </div>
  );

  if (report) {
    const clean = report.problems.length === 0;
    return (
      <section className={'legacy legacy--done' + (clean ? '' : ' legacy--problems')} aria-label="Old links put back">
        <div className="legacy__head">
          <strong className="legacy__title">{clean ? 'Everything is back' : 'Put back, with problems'}</strong>
          <Button size="sm" onClick={() => setLegacy(null)}>
            Dismiss
          </Button>
        </div>
        <div className="legacy__report">
          {report.restored.length > 0 && <ReportList title={report.restored.length + ' put back as your own files'} items={report.restored.map(show)} />}
          {report.removed.length > 0 && <ReportList title={report.removed.length + (report.removed.length === 1 ? ' link removed' : ' links removed')} items={report.removed.map(show)} />}
          {!clean && (
            <div className="legacy__list legacy__list--problem">
              <span className="legacy__list-title">{report.problems.length + (report.problems.length === 1 ? ' problem' : ' problems')}</span>
              <ul className="mono">
                {report.problems.map((p) => (
                  <li key={p.at}>
                    {show(p.at)} — {p.reason}
                    {left.has(p.at) && (
                      <button type="button" className="legacy__anyway" onClick={() => setRemoving(p)} disabled={busy}>
                        remove this link anyway — its text stays in the old folder ({show(legacy.zonePath)})
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {error && (
          <p className="legacy__error" role="alert">
            Could not do that — {error}
          </p>
        )}
        {edited}
        <p className="dim legacy__foot">The old folder {show(legacy.zonePath)} is left as it is, for you to look through; TDZ no longer uses it.</p>
        {removing && (
          <ConfirmDialog
            title="Remove link"
            confirmLabel="Remove link"
            onCancel={() => setRemoving(null)}
            onConfirm={() => {
              const { at } = removing;
              setRemoving(null);
              void restore([at]);
            }}
          >
            <p>
              Remove the link <strong className="mono">{show(removing.at)}</strong>? TDZ could not put back what was there before: {removing.reason.replace(/\.$/, '')}.
            </p>
            <p>Only the link goes. Its text stays in the old folder ({show(legacy.zonePath)}), where you can copy it from.</p>
          </ConfirmDialog>
        )}
      </section>
    );
  }

  const n = legacy.links.length;
  return (
    <section className="legacy" aria-label="Links from an earlier version">
      <div className="legacy__head">
        <p className="legacy__text">
          <strong className="legacy__title">Old links</strong>
          An earlier version of TDZ linked {n} of your files into its own folder. That was a misunderstanding: your files should stay yours, where you keep them.
        </p>
        <Button variant="primary" onClick={() => void restore()} busy={busy}>
          Put everything back
        </Button>
      </div>
      <button type="button" className="legacy__toggle" aria-expanded={listed} onClick={() => setListed(!listed)}>
        {listed ? '− hide the list' : '+ show what is linked'}
      </button>
      {listed && (
        <ul className="legacy__links mono">
          {legacy.links.map((l) => (
            <li key={l.at}>
              <span>{l.display}</span>
              <span className="legacy__how">{HOW[l.how]}</span>
            </li>
          ))}
        </ul>
      )}
      {edited}
      {error && (
        <p className="legacy__error" role="alert">
          Could not put things back — {error}
        </p>
      )}
    </section>
  );
}

function ReportList({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="legacy__list">
      <span className="legacy__list-title">{title}</span>
      <ul className="mono">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
