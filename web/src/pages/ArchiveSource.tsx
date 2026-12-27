import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { KbEntry, KbSource } from '../../../shared/api.ts';
import { formatAgo } from '../format.ts';
import { useIsDesktop } from '../hooks/useMediaQuery.ts';
import { useNow } from '../hooks/useNow.ts';
import { usePageTitle } from '../hooks/usePageTitle.ts';
import { archiveDocPath, archiveEditPath, archiveSourcePath, dirOf, docPathFromSplat } from '../lib/kb.ts';
import { buildTree, frontPageOf } from '../lib/kbTree.ts';
import { useAgentAt } from '../stores/agents.tsx';
import { useArchive } from '../stores/archive.tsx';
import { Button } from '../components/Button.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { AgentName } from '../components/agents/AgentName.tsx';
import { DocIcon } from '../components/archive/DocIcon.tsx';
import { DocTree } from '../components/archive/DocTree.tsx';
import { DocView } from '../components/archive/DocView.tsx';
import { HitList, useHitKeys } from '../components/archive/HitList.tsx';
import { NewDocDialog } from '../components/archive/NewDocDialog.tsx';
import { SearchBox } from '../components/archive/SearchBox.tsx';
import { useKbEntries } from '../components/archive/useKbEntries.ts';
import { useKbSearch } from '../components/archive/useKbSearch.ts';
import './ArchiveSource.css';

/** How many documents the cover lists under "recently changed". */
const RECENT = 8;

/**
 * /archive/<source>[/<path>]: one knowledge base. Desktop: its documents on the left, the open
 * one on the right (the front page, index.md or README.md, when none was picked). Phone: the
 * list, and a document on the whole screen once one is open.
 */
export function ArchiveSource() {
  const { source: sourceId = '', '*': splat = '' } = useParams();
  // the key: another knowledge base starts from scratch (its own open folders)
  return <SourcePage key={sourceId} sourceId={sourceId} splat={splat} />;
}

function SourcePage({ sourceId, splat }: { sourceId: string; splat: string }) {
  const docPath = docPathFromSplat(splat);
  const desktop = useIsDesktop();
  // The search inside this knowledge base lives in the address (?q=), like the one across all of
  // them: a reload or Back finds the results again, the open document marks the words, and on a
  // phone — where the list goes away while a document is open — coming back shows them still.
  const [params, setParams] = useSearchParams();
  const typed = params.get('q') ?? '';
  const setTyped = (value: string) => setParams(value === '' ? {} : { q: value }, { replace: true });
  const { sources, loaded, error } = useArchive();
  const source = sources.find((s) => s.id === sourceId);
  const list = useKbEntries(sourceId);
  const frontPage = list.entries ? frontPageOf(list.entries) : undefined;
  // desktop has room for a document beside the list from the start: the front page, when there is one
  const shownPath = docPath ?? (desktop ? (frontPage?.path ?? null) : null);
  // a document names the tab itself; the bare list is named after the knowledge base
  usePageTitle(source && shownPath === null ? source.label : null);

  // an address with a path we would never hand out ("a//b", "a/../b"): show the knowledge base instead
  if (splat !== '' && docPath === null) return <Navigate to={archiveSourcePath(sourceId)} replace />;

  if (!source) {
    return (
      <div className="kbsrc__lost">
        <Link to="/archive" className="kbsrc__crumb">
          ← Archive
        </Link>
        {!loaded && !list.unknown ? (
          // the store only reads once the server answers; the file list's own failure says so sooner
          (error ?? list.error) ? (
            <div role="alert">
              <EmptyState title="No signal" jp="信号なし" state="waiting">
                This knowledge base could not be read — {error ?? list.error}. It shows up by itself once the server answers.
              </EmptyState>
            </div>
          ) : (
            <div className="skeleton kbsrc__ghost" role="status" aria-label="Reading the knowledge base" />
          )
        ) : (
          <EmptyState title="No such knowledge base" jp="不明" state="waiting">
            Its folder may have been removed or renamed, or it was forgotten. The files, if they still exist, were not touched.
          </EmptyState>
        )}
      </div>
    );
  }

  return (
    <div className="kbsrc">
      {(desktop || docPath === null) && <SourcePanel source={source} entries={list.entries} error={list.error} current={shownPath} typed={typed} onTyped={setTyped} onChanged={list.refresh} />}
      {shownPath !== null ? (
        <DocView key={shownPath} source={source} path={shownPath} entry={list.entries?.find((e) => e.path === shownPath)} paths={list.entries?.map((e) => e.path) ?? null} onChanged={list.refresh} />
      ) : (
        desktop && list.entries !== null && <SourceCover source={source} entries={list.entries} />
      )}
    </div>
  );
}

type SourcePanelProps = {
  source: KbSource;
  entries: KbEntry[] | null;
  error: string | null;
  current: string | null;
  /** The search box's text: the page keeps it in the address. */
  typed: string;
  onTyped: (typed: string) => void;
  onChanged: () => Promise<void>;
};

/** The knowledge base itself: whose it is and where, the search inside it, NEW DOCUMENT, and the document tree. */
function SourcePanel({ source, entries, error, current, typed, onTyped, onChanged }: SourcePanelProps) {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  // an agent's knowledge base wears the agent's colour, as on its card
  const agent = useAgentAt(source.scope === 'agent' ? source.owner : null);
  const search = useKbSearch(typed, source.id);
  const keys = useHitKeys(search.hits, search.query);
  const tree = useMemo(() => (entries ? buildTree(entries) : null), [entries]);
  const searching = typed.trim() !== '';
  const status = !searching ? undefined : search.searching ? '…' : search.hits ? String(search.hits.length) : undefined;

  return (
    <aside className="kbsrc__side">
      <header className={'kbsrc__head kbsrc__head--' + source.scope} style={agent ? ({ '--kb-color': agent.color } as CSSProperties) : undefined}>
        <div className="kbsrc__top">
          <Link to="/archive" className="kbsrc__crumb">
            ← Archive
          </Link>
          <Button size="sm" variant="primary" onClick={() => setCreating(true)} disabled={entries === null} title="New document">
            + New
          </Button>
        </div>
        <h1 className="kbsrc__title">{source.label}</h1>
        <p className="kbsrc__whose">
          {source.scope === 'root' && <span className="tag">shared by every agent</span>}
          {source.scope === 'agent' && source.owner && <AgentName path={source.owner} name={source.ownerName ?? source.label} />}
          {source.scope === 'standalone' && <span className="tag tag--dim">folder</span>}
        </p>
        <p className="kbsrc__path mono" title={source.dir}>
          {source.display}
        </p>
      </header>

      <div className="kbsrc__tools">
        <SearchBox value={typed} onChange={onTyped} scope={source.label} onKeyDown={keys.onKeyDown} status={status} />
      </div>

      <div className="kbsrc__list">
        {searching ? (
          search.error ? (
            <p className="kbsrc__note" role="alert">
              The search failed — {search.error}
            </p>
          ) : search.hits === null ? (
            <p className="kbsrc__note mono dim cursor">searching</p>
          ) : search.hits.length === 0 ? (
            <EmptyState size="slim" state="waiting" title="No match" jp="該当なし" className="kbsrc__blank">
              Nothing here has <strong>{search.query}</strong>.
            </EmptyState>
          ) : (
            <HitList hits={search.hits} query={search.query} active={keys.active} openPath={current} />
          )
        ) : tree === null ? (
          error ? (
            <p className="kbsrc__note" role="alert">
              Could not list the documents — {error}
            </p>
          ) : (
            <div className="kbsrc__ghosts" role="status" aria-label="Reading the documents">
              <div className="skeleton skeleton--line" />
              <div className="skeleton skeleton--line" />
              <div className="skeleton skeleton--line" />
            </div>
          )
        ) : tree.total === 0 ? (
          <EmptyState size="slim" title="Nothing written yet" jp="白紙" className="kbsrc__blank">
            Anything you or an agent saves into <span className="mono">{source.display}</span> shows up here on its own.
          </EmptyState>
        ) : (
          <DocTree sourceId={source.id} tree={tree} current={current} />
        )}
      </div>

      {creating && entries && (
        <NewDocDialog
          sourceId={source.id}
          sourceDisplay={source.display}
          folder={current ? dirOf(current) : ''}
          existing={entries.map((e) => e.path)}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            void onChanged();
            // a new document is there to be written: straight into the editor
            navigate(archiveEditPath(source.id, created.path));
          }}
        />
      )}
    </aside>
  );
}

/** Desktop, nothing open and no front page: what changed lately, to pick from. */
function SourceCover({ source, entries }: { source: KbSource; entries: KbEntry[] }) {
  const now = useNow(30_000);
  const recent = [...entries].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, RECENT);
  return (
    <section className="kbcover">
      <p className="kbcover__no mono" aria-hidden="true">
        TDZ-04 / {source.label}
      </p>
      {recent.length === 0 ? (
        <EmptyState title="An empty shelf" jp="空き棚" className="kbcover__blank">
          Press <strong>+ NEW</strong> to write the first document, or let an agent save one into <span className="mono">{source.display}</span>. A file called{' '}
          <span className="mono">index.md</span> becomes the front page.
        </EmptyState>
      ) : (
        <>
          <h2>Recently changed</h2>
          <ol className="kbcover__list">
            {recent.map((entry) => (
              <li key={entry.path}>
                <Link to={archiveDocPath(source.id, entry.path)} className="kbcover__row">
                  <DocIcon kind={entry.kind} />
                  <span className="kbcover__title">{entry.title}</span>
                  <span className="kbcover__path mono">{entry.path}</span>
                  <span className="kbcover__when mono">{formatAgo(entry.mtimeMs, now)}</span>
                </Link>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
