import { useDeferredValue, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { KbEntry, KbSource } from '../../../../shared/api.ts';
import { deleteKbDoc, errorText } from '../../api.ts';
import { formatAgo, formatClock } from '../../format.ts';
import { useIsDesktop, useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { useNow } from '../../hooks/useNow.ts';
import { usePageTitle } from '../../hooks/usePageTitle.ts';
import { formatBytes } from '../../lib/agents.ts';
import { absolutePath, archiveDocPath, archiveEditPath, archiveSourcePath, baseOf, dirOf, isWritable, kindOfPath, rawUrl } from '../../lib/kb.ts';
import { findWords, markPieces, searchWords } from '../../lib/marks.ts';
import { Button } from '../Button.tsx';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { EmptyState } from '../EmptyState.tsx';
import { Menu, MenuItem } from '../Menu.tsx';
import { Modal } from '../Modal.tsx';
import { useToast } from '../Toaster.tsx';
import { KIND_STAMP } from './DocIcon.tsx';
import { HtmlFrame } from './HtmlFrame.tsx';
import { MarkdownView } from './MarkdownView.tsx';
import { MoveDialog } from './MoveDialog.tsx';
import { NewDocDialog } from './NewDocDialog.tsx';
import { copyText } from './copyText.ts';
import { useKbDoc } from './useKbDoc.ts';
import './DocView.css';

export type DocViewProps = {
  source: KbSource;
  /** The document's path inside the knowledge base. */
  path: string;
  /** The file as the polled list knows it; undefined while the list loads, or when the file is not in it. */
  entry: KbEntry | undefined;
  /** Every path of the knowledge base (names that are taken), or null while the list loads. */
  paths: readonly string[] | null;
  /** Call after creating, moving or deleting: the list is read again. */
  onChanged: () => Promise<void>;
};

/** History entries a document was already shown at. Arriving at one of them again is the browser's back or forward. */
const shownAt = new Set<string>();
const SHOWN_AT_MAX = 500;

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
    <path d={d} />
  </svg>
);

/**
 * One document, for reading. Markdown is rendered, HTML runs in a sandboxed frame, text is shown
 * as it is, images directly; anything else can be downloaded. Above it the actions: EDIT, COPY
 * PATH (how an agent is pointed at a document), OPEN RAW, and behind "⋯" rename/move and delete.
 */
export function DocView({ source, path, entry, paths, onChanged }: DocViewProps) {
  const desktop = useIsDesktop();
  // COPY PATH and OPEN RAW are buttons of their own where the bar has the room; otherwise they are in the "⋯" menu
  const roomy = useMediaQuery('(min-width: 1200px)');
  const navigate = useNavigate();
  const notify = useToast();
  const now = useNow(30_000);
  const [params] = useSearchParams();
  // The words of the search the reader came from (or is typing beside the document) are marked in
  // the text. Deferred: marking re-renders the whole document, and typing must not wait for it.
  const query = useDeferredValue(params.get('q') ?? '');
  const words = searchWords(query);

  // A document opened by a link or from the list starts at its top (the page may have been
  // scrolled far down the one before). Back and forward are left to the browser, which puts the
  // page where it was; an address with a heading is the document's own business.
  // (The router cannot say how we got here: inside App's <Routes location> every arrival reads as
  // "POP". The history entry's key can — a new one for every link followed.)
  const { hash, key } = useLocation();
  useEffect(() => {
    const returning = shownAt.has(key);
    if (shownAt.size >= SHOWN_AT_MAX) shownAt.clear();
    shownAt.add(key);
    if (!returning && hash === '') window.scrollTo(0, 0);
    // once per document: the page keys this component by the document's path
  }, []);

  const [dialog, setDialog] = useState<'move' | 'delete' | 'create' | 'path' | null>(null);
  /** Moved or deleted from here a moment ago: this page is on its way out and must not call its document missing
   *  when the refreshed list no longer has it. */
  const [leaving, setLeaving] = useState(false);
  const kind = entry?.kind ?? kindOfPath(path);
  const readable = kind === 'markdown' || kind === 'text';
  const writable = isWritable(path);
  const gone = paths !== null && entry === undefined && !leaving;
  const raw = rawUrl(source.id, path);
  const fullPath = absolutePath(source.dir, path);
  const title = entry?.title || baseOf(path);
  usePageTitle(gone ? null : title);
  /** Words are marked in the text, and the strip that says so is up. */
  const marked = words.length > 0 && readable && !gone;

  async function copyPath() {
    if (await copyText(fullPath)) notify('Path copied — paste it into a prompt', 'info');
    else setDialog('path'); // no clipboard on this page: show it, to be copied by hand
  }

  async function remove() {
    setDialog(null);
    try {
      await deleteKbDoc(source.id, path);
      notify(baseOf(path) + ' moved to the trash', 'info');
      setLeaving(true);
      navigate(archiveSourcePath(source.id), { replace: true });
      void onChanged();
    } catch (err) {
      notify('Delete failed — ' + errorText(err));
    }
  }

  // reading comes first: on a phone EDIT is a quiet button in the slim bar, on desktop the first of the row
  const editButton = writable && !gone && (
    <Button size="sm" variant={desktop ? 'primary' : 'ghost'} className="kbpage__edit" onClick={() => navigate(archiveEditPath(source.id, path))}>
      Edit
    </Button>
  );
  const menu = !gone && (
    <Menu label="Document actions" trigger={icon('M5 12h.01M12 12h.01M19 12h.01')}>
      {(close) => (
        <>
          {!roomy && (
            <>
              <MenuItem
                onSelect={() => {
                  close();
                  void copyPath();
                }}
              >
                Copy path
              </MenuItem>
              <MenuItem
                onSelect={() => {
                  close();
                  window.open(raw, '_blank', 'noopener,noreferrer');
                }}
              >
                Open raw
              </MenuItem>
            </>
          )}
          <MenuItem
            onSelect={() => {
              close();
              setDialog('move');
            }}
          >
            Rename / move
          </MenuItem>
          <MenuItem
            danger
            onSelect={() => {
              close();
              setDialog('delete');
            }}
          >
            Delete
          </MenuItem>
          <div className="menu__note">{fullPath}</div>
        </>
      )}
    </Menu>
  );

  return (
    // only a page that is really shown in its frame gets the frame's layout (no padding, the frame filling the sheet)
    <article className={'kbpage' + (kind === 'html' && entry !== undefined ? ' kbpage--html' : '') + (marked ? ' kbpage--marked' : '')}>
      <header className="kbpage__head">
        <div className="kbpage__bar">
          {!desktop && (
            // back to the list — with the search, when the reader came from its results
            <Link to={archiveSourcePath(source.id, { q: params.get('q') ?? undefined })} className="kbpage__back" aria-label={'Back to ' + source.label}>
              {icon('M14 6l-6 6 6 6')}
            </Link>
          )}
          {desktop ? (
            <p className="kbpage__id">
              <span className="tag tag--dim">{KIND_STAMP[kind]}</span>
              <span className="kbpage__path mono" title={fullPath}>
                <bdi>{path}</bdi>
              </span>
            </p>
          ) : (
            <p className="kbpage__name">{title}</p>
          )}
          <div className="kbpage__actions">
            {editButton}
            {roomy && !gone && (
              <>
                <Button size="sm" onClick={() => void copyPath()} title={'Copy ' + fullPath + ' — to point an agent at this document'}>
                  Copy path
                </Button>
                <a className="btn btn--ghost btn--sm" href={raw} target="_blank" rel="noopener noreferrer" title="The file exactly as it is on disk, in a new tab">
                  <span className="btn__label">Open raw</span>
                </a>
              </>
            )}
            {menu}
          </div>
        </div>
        {/* in the part that stays in view: the first mark may be far down the page, and this is the way to be rid of them */}
        {marked && (
          <p className="kbpage__marked mono">
            <span>
              marked: <mark>{words.join(' ')}</mark>
            </span>
            <Link to={archiveDocPath(source.id, path)} replace>
              clear
            </Link>
          </p>
        )}
      </header>

      <div className="kbpage__body">
        {gone ? (
          <EmptyState
            className="kbpage__gone"
            title="No such document"
            jp="未執筆"
            state="waiting"
            action={
              <>
                {writable && (
                  <Button variant="primary" onClick={() => setDialog('create')}>
                    Write it
                  </Button>
                )}
                <Button onClick={() => navigate(archiveSourcePath(source.id))}>All documents</Button>
              </>
            }
          >
            There is no <strong className="mono">{path}</strong> in {source.display}. It may have been moved or deleted — or a link points at a page nobody has written yet.
          </EmptyState>
        ) : readable ? (
          <TextDocument source={source} path={path} kind={kind} diskMtimeMs={entry?.mtimeMs} words={words} />
        ) : leaving ? null : entry === undefined ? (
          // frames and pictures wait for the file list: their address carries the file's time, and loading them twice would flicker
          <div className="skeleton kbpage__ghost" role="status" aria-label="Reading the document" />
        ) : kind === 'html' ? (
          <HtmlFrame src={raw} title={title} version={entry.mtimeMs} />
        ) : kind === 'image' ? (
          <figure className="kbpage__image">
            <img src={raw + '?v=' + entry.mtimeMs} alt={title} />
          </figure>
        ) : (
          <div className="kbpage__other">
            <p>
              <strong className="mono">{baseOf(path)}</strong> is not a document TDZ can show ({formatBytes(entry.size)}).
            </p>
            <a className="btn btn--ghost" href={raw} download={baseOf(path)}>
              <span className="btn__label">Download</span>
            </a>
          </div>
        )}
      </div>

      {entry && (
        <footer className="kbpage__foot mono">
          <span className="kbpage__foot-path" title={fullPath}>
            {source.display}/{path}
          </span>
          <span>
            {formatBytes(entry.size)} · changed {formatAgo(entry.mtimeMs, now)}
          </span>
        </footer>
      )}

      {dialog === 'move' && paths && (
        <MoveDialog
          sourceId={source.id}
          sourceDisplay={source.display}
          path={path}
          existing={paths}
          onClose={() => setDialog(null)}
          onMoved={async (moved) => {
            // the list first, so the new address finds its document in it (the dialog stays up, busy, meanwhile)
            setLeaving(true);
            await onChanged();
            navigate(archiveDocPath(source.id, moved.path), { replace: true });
          }}
        />
      )}
      {dialog === 'create' && paths && (
        <NewDocDialog
          sourceId={source.id}
          sourceDisplay={source.display}
          folder={dirOf(path)}
          suggested={path}
          existing={paths}
          onClose={() => setDialog(null)}
          onCreated={(created) => {
            setDialog(null);
            void onChanged();
            navigate(archiveEditPath(source.id, created.path));
          }}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog title="Delete document" confirmLabel="Move to trash" onCancel={() => setDialog(null)} onConfirm={() => void remove()}>
          <p>
            Move <strong className="mono">{path}</strong> out of {source.display} into TDZ's trash? It is not deleted for good, but it is gone from the knowledge base — for the agents
            too.
          </p>
        </ConfirmDialog>
      )}
      {dialog === 'path' && (
        <Modal title="Copy path" kind="alert" onClose={() => setDialog(null)} footer={<Button onClick={() => setDialog(null)}>Done</Button>}>
          <p className="dim">This page has no access to the clipboard (it needs https). Select the path and copy it:</p>
          <textarea className="kbpage__copy mono" readOnly rows={3} value={fullPath} onFocus={(e) => e.currentTarget.select()} data-autofocus />
        </Modal>
      )}
    </article>
  );
}

/** A markdown or text document: its text loaded, rendered, and swapped for the newer one when the file changes on disk. */
function TextDocument({ source, path, kind, diskMtimeMs, words }: { source: KbSource; path: string; kind: 'markdown' | 'text'; diskMtimeMs: number | undefined; words: string[] }) {
  const { phase, doc, error, refreshedAt, reload } = useKbDoc(source.id, path, diskMtimeMs);

  if (phase === 'loading') {
    return (
      <div className="kbpage__ghosts" role="status" aria-label="Reading the document">
        <div className="skeleton skeleton--line" />
        <div className="skeleton skeleton--line" />
        <div className="skeleton skeleton--line" />
        <div className="skeleton skeleton--line" />
      </div>
    );
  }
  if (phase === 'missing') return <p className="dim">The file is gone.</p>;
  if (phase === 'failed' || doc === null) {
    return (
      <div className="kbpage__failed">
        <p role="alert">Could not open this document — {error}</p>
        <Button size="sm" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <>
      {kind === 'markdown' ? (
        <MarkdownView sourceId={source.id} docPath={path} text={doc.content} words={words} outline />
      ) : (
        <pre className="kbpage__text">{markPieces(doc.content, findWords(doc.content, words)).map((piece, n) => (piece.marked ? <mark key={n}>{piece.text}</mark> : piece.text))}</pre>
      )}
      {refreshedAt !== null && (
        <p className="kbpage__fresh mono" role="status">
          changed on disk — showing the version of {formatClock(refreshedAt)}
        </p>
      )}
    </>
  );
}
