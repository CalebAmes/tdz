// Editing one text file where it lives: load, edit, save with a check that nobody else changed
// it meanwhile, and a guard against leaving with unsaved edits. Laid out like the terminal view:
// a slim bar above (back, the path, the modified dot, SAVE), the editor filling the rest, a
// status line below.
// The component does not know where the file comes from: the page hands it `load` and `save`
// (the Agents pages use GET/PUT /api/files with an absolute path), and may add a column beside
// the editor (a skill's file list) and buttons to the bar.
import { useCallback, useDeferredValue, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, errorText } from '../../api.ts';
import { formatMoment } from '../../format.ts';
import { useIsDesktop, useMediaQuery } from '../../hooks/useMediaQuery.ts';
import { baseName, formatBytes } from '../../lib/agents.ts';
import { Button } from '../Button.tsx';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { useToast } from '../Toaster.tsx';
import { CodeEditor } from './CodeEditor.tsx';
import type { EditorLanguage } from './language.ts';
import { detectLineEnding, fromEditorText, toEditorText } from './lineEndings.ts';
import type { LineEnding } from './lineEndings.ts';
import { useUnsavedGuard } from './useUnsavedGuard.ts';
import type { Leaving } from './useUnsavedGuard.ts';
import './FileEditor.css';

/** A file as it is on disk. */
export type EditorFile = {
  content: string;
  mtimeMs: number;
  size: number;
  /** The path as the server shows it ("~/agents/CLAUDE.md"); replaces `title` once known. */
  display?: string;
  /** When the path is a link: the real file that will be written (its display path). */
  linkTo?: string;
};

export type FileEditorProps = {
  /** The file's path for the bar and the status line, until `load` knows better. */
  title: string;
  language: EditorLanguage;
  /** Reads the file. null = it does not exist yet: the editor starts empty and saving creates it. */
  load: (signal: AbortSignal) => Promise<EditorFile | null>;
  /** Writes the file. `expectedMtimeMs` is what was loaded (0 for a file seen missing), or undefined to overwrite
   *  whatever is there. Must reject with an ApiError of status 409 when the file changed since. */
  save: (content: string, expectedMtimeMs: number | undefined) => Promise<{ mtimeMs: number; size: number }>;
  /** Where the back arrow goes. */
  backTo: string;
  /** After each successful save (lists that show sizes or descriptions want to reload). */
  onSaved?: () => void;
  /** A column beside the editor on desktop, a strip above it on a phone. `go` navigates, asking first when there are unsaved edits. */
  side?: (go: (to: string) => void) => ReactNode;
  /** Extra buttons in the bar, left of SAVE. */
  actions?: ReactNode;
  /** The draft as a reader will see it (the Archive's rendered markdown). Wide screens: a second pane right of the
   *  editor; narrower ones: behind a PREVIEW button in the bar, in the editor's place. */
  preview?: (draft: string) => ReactNode;
  /** The file's modification time as the page last saw it on disk (from a poll). When a new value is not what the
   *  editor holds, someone else wrote the file: without unsaved edits it is reloaded quietly, with edits the
   *  CHANGED ON DISK banner shows, as after a refused save. */
  diskMtimeMs?: number;
};

/** What was loaded (or last saved). `content` is the file's text as the editor holds it — every line break a "\n" — so
 *  that "modified" compares like with like; `ending` is what the file really uses, put back when saving. */
type OnDisk = { file: EditorFile | null; content: string; ending: LineEnding };
type Phase = 'loading' | 'ready' | 'failed';

/** From this width the editor and its preview fit side by side. */
const SPLIT_QUERY = '(min-width: 1100px)';

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
    <path d={d} />
  </svg>
);


export function FileEditor({ title, language, load, save, backTo, onSaved, side, actions, preview, diskMtimeMs }: FileEditorProps) {
  const navigate = useNavigate();
  const desktop = useIsDesktop();
  const notify = useToast();
  const split = useMediaQuery(SPLIT_QUERY) && preview !== undefined;
  /** Narrow screens: the preview is shown in the editor's place. */
  const [previewing, setPreviewing] = useState(false);

  const [phase, setPhase] = useState<Phase>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [disk, setDisk] = useState<OnDisk>({ file: null, content: '', ending: 'lf' });
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  /** The save was refused because the file changed since it was loaded. */
  const [conflict, setConflict] = useState(false);
  /** An attempt to leave with unsaved edits, while the question is on screen. */
  const [leaving, setLeaving] = useState<Leaving | null>(null);

  const dirty = draft !== disk.content;
  const path = disk.file?.display ?? title;
  const linkTo = disk.file?.linkTo;

  // "quiet": the text on screen is swapped for the one on disk without the loading state in between,
  // and a failure leaves everything as it is (the next save will say what is wrong)
  const reload = useCallback(
    async (signal: AbortSignal, quiet = false) => {
      if (!quiet) {
        setPhase('loading');
        setLoadError(null);
      }
      setConflict(false);
      try {
        const file = await load(signal);
        if (signal.aborted) return;
        const raw = file?.content ?? '';
        const text = toEditorText(raw);
        setDisk({ file, content: text, ending: detectLineEnding(raw) });
        setDraft(text);
        setPhase('ready');
      } catch (err) {
        if (signal.aborted || quiet) return;
        setLoadError(errorText(err));
        setPhase('failed');
      }
    },
    [load],
  );

  useEffect(() => {
    const aborter = new AbortController();
    void reload(aborter.signal);
    setSavedAt(null);
    return () => aborter.abort();
  }, [reload]);

  const write = useCallback(
    async (overwrite = false) => {
      if (saving || phase !== 'ready') return;
      setSaving(true);
      setConflict(false);
      const text = draft;
      try {
        // a file seen missing is sent with expected 0: "create it, unless someone else already did"
        const meta = await save(fromEditorText(text, disk.ending), overwrite ? undefined : (disk.file?.mtimeMs ?? 0));
        // a file with mixed endings has now been written with LF throughout
        setDisk({ file: { ...disk.file, ...meta, content: text }, content: text, ending: disk.ending === 'mixed' ? 'lf' : disk.ending });
        setSavedAt(new Date());
        onSaved?.();
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) setConflict(true);
        else notify('Save failed — ' + errorText(err));
      }
      setSaving(false);
    },
    [saving, phase, draft, save, disk.file, disk.ending, onSaved, notify],
  );

  // The page saw a new modification time on disk. Only a NEW value counts: right after a save the
  // page's last poll is still the old time, and that must not look like someone else's change.
  const held = useRef({ phase, dirty, saving, mtimeMs: disk.file?.mtimeMs, reload });
  held.current = { phase, dirty, saving, mtimeMs: disk.file?.mtimeMs, reload };
  useEffect(() => {
    const now = held.current;
    if (diskMtimeMs === undefined || now.phase !== 'ready' || now.saving || now.mtimeMs === undefined || diskMtimeMs === now.mtimeMs) return;
    if (now.dirty) {
      setConflict(true);
      return;
    }
    const aborter = new AbortController();
    void now.reload(aborter.signal, true);
    return () => aborter.abort();
  }, [diskMtimeMs]);

  const onLeaveAttempt = useCallback((attempt: Leaving) => setLeaving(attempt), []);
  const guard = useUnsavedGuard(dirty, onLeaveAttempt);

  /** Goes somewhere, asking first when there are unsaved edits. */
  const go = (to: string) => {
    if (dirty) setLeaving({ kind: 'link', to });
    else navigate(to);
  };

  const column = side?.(go);
  // the preview may lag a keystroke behind, so that typing never waits for it
  const previewDraft = useDeferredValue(draft);
  const showPreview = preview !== undefined && (split || previewing);

  let status: string;
  if (phase === 'loading') status = 'loading…';
  else if (disk.file === null) status = 'new file — not on disk until saved';
  else status = formatBytes(disk.file.size) + (disk.ending === 'crlf' ? ' · CRLF' : '') + ' · ' + (savedAt ? 'saved ' + formatMoment(savedAt.getTime(), Date.now()) : 'from disk ' + formatMoment(disk.file.mtimeMs, Date.now()));

  return (
    <div className="fedit">
      <header className="fedit__head">
        <button type="button" className="fedit__back" onClick={() => go(backTo)} aria-label="Back">
          {icon('M14 6l-6 6 6 6')}
        </button>
        <span className="fedit__path mono" title={path + (linkTo ? ' → ' + linkTo : '')}>
          <bdi>{desktop ? path : baseName(path)}</bdi>
        </span>
        {linkTo && (
          <span className="fedit__link mono" title={'A link: edits are written to ' + linkTo}>
            → {desktop ? linkTo : baseName(linkTo)}
          </span>
        )}
        {dirty && <span className="fedit__dot" title="Modified, not saved" aria-label="modified" />}
        <span className="fedit__spacer" />
        <span className="fedit__lang tag tag--dim">{language}</span>
        {actions}
        {preview && !split && (
          <Button size="sm" pressed={previewing} onClick={() => setPreviewing(!previewing)} title="Show the text as it will be read">
            Preview
          </Button>
        )}
        <Button size="sm" variant="primary" onClick={() => void write()} disabled={!dirty || saving || phase !== 'ready'} title="Save (Ctrl/Cmd+S)">
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </header>

      <div className="fedit__body">
        {desktop && column}
        <div className="fedit__main">
          {!desktop && column}
          {phase === 'failed' ? (
            <div className="fedit__failed">
              <p role="alert">
                Could not open {path} — {loadError}
              </p>
              <Button size="sm" onClick={() => void reload(new AbortController().signal)}>
                Try again
              </Button>
            </div>
          ) : (
            <div className="fedit__panes">
              {/* the editor stays mounted behind a narrow screen's preview: its undo history and cursor are kept */}
              <CodeEditor
                doc={draft}
                language={language}
                onChange={setDraft}
                onSave={() => void write()}
                autoFocus={desktop}
                placeholder={phase === 'loading' ? 'loading…' : 'Empty. Write something.'}
                className={[phase === 'loading' ? 'is-loading' : '', showPreview && !split ? 'is-covered' : ''].filter(Boolean).join(' ') || undefined}
              />
              {showPreview && <div className="fedit__preview">{preview(previewDraft)}</div>}
            </div>
          )}
        </div>
      </div>

      {disk.ending === 'mixed' && phase === 'ready' && (
        <p className="fedit__notice" role="note">
          Mixed line endings — saving will normalise them to LF.
        </p>
      )}
      {conflict ? (
        <div className="fedit__conflict" role="alert">
          <span>
            <strong>Changed on disk</strong> since you opened it — by another device, an agent, or you in another tab.
          </span>
          <span className="fedit__conflict-actions">
            <Button size="sm" onClick={() => void reload(new AbortController().signal)} title="Throw away these edits and load what is on disk">
              Reload
            </Button>
            <Button size="sm" variant="danger" onClick={() => void write(true)} title="Write these edits over the version on disk">
              Overwrite
            </Button>
          </span>
        </div>
      ) : (
        <footer className="fedit__status mono">
          <span className="fedit__status-path" title={path}>
            {linkTo ? 'writes to ' + linkTo : path}
          </span>
          <span className="fedit__status-info">{status}</span>
        </footer>
      )}

      {leaving !== null && (
        <ConfirmDialog
          title="Unsaved changes"
          confirmLabel="Leave without saving"
          onCancel={() => {
            guard.stay(leaving);
            setLeaving(null);
          }}
          onConfirm={() => {
            const attempt = leaving;
            setLeaving(null);
            guard.leave(attempt);
          }}
        >
          <p>
            <strong className="mono">{baseName(path)}</strong> has edits that are not saved. Leave and lose them?
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
