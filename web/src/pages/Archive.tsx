import { Suspense, lazy, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import type { KbSource } from '../../../shared/api.ts';
import { errorText, forgetKbSource } from '../api.ts';
import { useIsDesktop } from '../hooks/useMediaQuery.ts';
import { useNow } from '../hooks/useNow.ts';
import { useServerLink } from '../hooks/useServerLink.ts';
import { archiveSourcePath } from '../lib/kb.ts';
import { ArchiveProvider, useArchive } from '../stores/archive.tsx';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { PageHead } from '../components/PageHead.tsx';
import { useToast } from '../components/Toaster.tsx';
import { AddFolderDialog } from '../components/archive/AddFolderDialog.tsx';
import { HitList, useHitKeys } from '../components/archive/HitList.tsx';
import { SearchBox } from '../components/archive/SearchBox.tsx';
import { SourceCard } from '../components/archive/SourceCard.tsx';
import { useKbSearch } from '../components/archive/useKbSearch.ts';
import './Archive.css';

// Reading a document needs the markdown renderer, editing one the editor (CodeMirror): both are
// loaded when first needed, not with the app.
const ArchiveSource = lazy(() => import('./ArchiveSource.tsx').then((m) => ({ default: m.ArchiveSource })));
const ArchiveEdit = lazy(() => import('./ArchiveEdit.tsx').then((m) => ({ default: m.ArchiveEdit })));

/** While a lazy page's code is on its way. */
const loading = <p className="mono dim cursor">loading</p>;

/**
 * The Archive: the knowledge bases TDZ found, read and edited where they are.
 *   /archive                       every knowledge base, and a search across all of them
 *   /archive/<source>              one knowledge base: its documents
 *   /archive/<source>/<path>       one document
 *   /archive/edit/<source>/<path>  the editor for it
 * ("edit" can never be a source: the server's ids are 16 hex characters.)
 */
export function Archive() {
  return (
    <ArchiveProvider>
      <Suspense fallback={loading}>
        <Routes>
          <Route index element={<ArchiveHome />} />
          <Route path="edit/:source/*" element={<ArchiveEdit />} />
          <Route path=":source/*" element={<ArchiveSource />} />
        </Routes>
      </Suspense>
    </ArchiveProvider>
  );
}

const GROUPS: { scope: KbSource['scope']; title: string; jp: string }[] = [
  { scope: 'root', title: 'Shared', jp: '共有' },
  { scope: 'agent', title: 'Agents', jp: 'エージェント' },
  { scope: 'standalone', title: 'Folders', jp: 'フォルダ' },
];

function ArchiveHome() {
  const { sources, loaded, error, refresh } = useArchive();
  const navigate = useNavigate();
  const notify = useToast();
  const now = useNow(30_000);
  const desktop = useIsDesktop();
  const offline = useServerLink().status === 'offline';
  const [adding, setAdding] = useState(false);
  const [forgetting, setForgetting] = useState<KbSource | null>(null);

  // the query lives in the address, so coming back from a document finds the results again
  const [params, setParams] = useSearchParams();
  const typed = params.get('q') ?? '';
  const setTyped = (value: string) => setParams(value === '' ? {} : { q: value }, { replace: true });
  const search = useKbSearch(typed);
  const keys = useHitKeys(search.hits, search.query);

  async function forget(source: KbSource) {
    setForgetting(null);
    try {
      await forgetKbSource(source.id);
    } catch (err) {
      notify('Could not forget ' + source.label + ' — ' + errorText(err));
    }
    void refresh();
  }

  const status = typed.trim() === '' ? undefined : search.searching ? 'searching…' : search.hits ? search.hits.length + (search.hits.length === 1 ? ' hit' : ' hits') : undefined;
  const addButton = (
    <Button size="sm" onClick={() => setAdding(true)}>
      + Add folder
    </Button>
  );

  return (
    <>
      <PageHead title="Archive" jp="アーカイブ" no="TDZ-04" />

      <div className="archive__search">
        {/* with a keyboard at hand the box is ready to type into; on a phone that would raise the keyboard unasked */}
        <SearchBox size="lg" value={typed} onChange={setTyped} scope="every knowledge base" onKeyDown={keys.onKeyDown} status={status} autoFocus={desktop} />
      </div>

      {typed.trim() !== '' ? (
        <section className="archive__results" aria-label="Search results">
          {search.error ? (
            <p className="archive__note" role="alert">
              The search failed — {search.error}
            </p>
          ) : search.hits === null ? (
            <p className="archive__note mono dim cursor">searching</p>
          ) : search.hits.length === 0 ? (
            <EmptyState size="slim" state="waiting" title="No match" jp="該当なし">
              Nothing in any knowledge base has <strong>{search.query}</strong>. Every word must occur in the document.
            </EmptyState>
          ) : (
            <HitList hits={search.hits} query={search.query} active={keys.active} showSource />
          )}
        </section>
      ) : !loaded ? (
        error || offline ? (
          // the list is read once the server answers: say so instead of a placeholder that never fills
          <div role="alert">
            <EmptyState title="No signal" jp="信号なし" state="waiting">
              The knowledge bases could not be read — {error ?? 'the server is not answering'}. They show up by themselves once it does.
            </EmptyState>
          </div>
        ) : (
          <div className="archive__cards" role="status" aria-label="Reading the knowledge bases">
            <div className="skeleton archive__ghost" />
            <div className="skeleton archive__ghost" />
          </div>
        )
      ) : sources.length === 0 ? (
        <EmptyState
          className="archive__blank"
          title="Nothing filed yet"
          jp="未登録"
          action={
            <Button variant="primary" onClick={() => setAdding(true)}>
              + Add folder
            </Button>
          }
        >
          A knowledge base is a folder called <code>kb</code> next to an agent's instructions — anything you or an agent writes there shows up here. Point TDZ at your agents on
          the <Link to="/agents">Agents page</Link>, or add any folder of notes on its own.
        </EmptyState>
      ) : (
        <div className="archive__groups">
          {GROUPS.map((group) => {
            const list = sources.filter((s) => s.scope === group.scope);
            // the folders group is always there: it is where ADD FOLDER lives
            if (list.length === 0 && group.scope !== 'standalone') return null;
            return (
              <section key={group.scope} className="archive__group">
                <div className="archive__bar">
                  <h2 className="section-title">
                    {group.title}
                    <span className="jp">{group.jp}</span>
                  </h2>
                  {group.scope === 'standalone' && addButton}
                </div>
                {list.length === 0 ? (
                  <p className="archive__hint dim">Folders of notes that belong to no agent. None added.</p>
                ) : (
                  <div className="archive__cards">
                    {list.map((source, i) => (
                      <div key={source.id} className="rise" style={{ '--i': i } as CSSProperties}>
                        <SourceCard source={source} now={now} onForget={source.scope === 'standalone' ? () => setForgetting(source) : undefined} />
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          <p className="archive__foot dim">
            A knowledge base is a folder called <code>kb</code> next to an agent's instructions — anything you or an agent writes there shows up here.
          </p>
        </div>
      )}

      {adding && (
        <AddFolderDialog
          onClose={() => setAdding(false)}
          onAdded={(source) => {
            setAdding(false);
            void refresh();
            navigate(archiveSourcePath(source.id));
          }}
        />
      )}
      {forgetting && (
        <ConfirmDialog title="Forget this folder" confirmLabel="Forget" onCancel={() => setForgetting(null)} onConfirm={() => void forget(forgetting)}>
          <p>
            Take <strong className="mono">{forgetting.display}</strong> off the Archive? The folder and every file in it stay exactly as they are; you can add it again any time.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
