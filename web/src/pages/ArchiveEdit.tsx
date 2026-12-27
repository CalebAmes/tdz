import { useCallback } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { ApiError, readKbDoc, writeKbDoc } from '../api.ts';
import { usePageTitle } from '../hooks/usePageTitle.ts';
import { archiveDocPath, archiveSourcePath, baseOf, docPathFromSplat, isWritable, kindOfPath } from '../lib/kb.ts';
import { useArchive } from '../stores/archive.tsx';
import { EditorScreen } from '../components/editor/EditorScreen.tsx';
import { FileEditor } from '../components/editor/FileEditor.tsx';
import type { EditorFile } from '../components/editor/FileEditor.tsx';
import { languageFor } from '../components/editor/language.ts';
import { MarkdownView } from '../components/archive/MarkdownView.tsx';
import { useKbEntries } from '../components/archive/useKbEntries.ts';
import './ArchiveEdit.css';

/**
 * /archive/edit/<source>/<path>: the editor for one document, where the file is. The app's own
 * file editor (save with a conflict check, unsaved-changes guard) with two things from the
 * Archive: the draft rendered beside it for markdown, and the polled file list telling it when
 * the file changed on disk while it is open.
 */
export function ArchiveEdit() {
  const { source: sourceId = '', '*': splat = '' } = useParams();
  const path = docPathFromSplat(splat);
  const { sources } = useArchive();
  const source = sources.find((s) => s.id === sourceId);
  const list = useKbEntries(sourceId);
  const refresh = list.refresh;
  usePageTitle(path ? 'Editing ' + baseOf(path) : null);

  const load = useCallback(
    async (signal: AbortSignal): Promise<EditorFile | null> => {
      try {
        const { entry, content } = await readKbDoc(sourceId, path ?? '', signal);
        return { content, mtimeMs: entry.mtimeMs, size: entry.size };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null; // not written yet: saving creates it
        throw err;
      }
    },
    [sourceId, path],
  );
  const save = useCallback((content: string, expectedMtimeMs: number | undefined) => writeKbDoc(sourceId, path ?? '', content, expectedMtimeMs), [sourceId, path]);
  // the tree shows titles and the list carries the new modification time
  const onSaved = useCallback(() => void refresh(), [refresh]);
  const preview = useCallback(
    (draft: string) => (
      <div className="kbpreview">
        <MarkdownView sourceId={sourceId} docPath={path ?? ''} text={draft} />
      </div>
    ),
    [sourceId, path],
  );

  if (path === null || !isWritable(path)) return <Navigate to={path === null ? archiveSourcePath(sourceId) : archiveDocPath(sourceId, path)} replace />;

  return (
    <EditorScreen>
      <FileEditor
        key={sourceId + '/' + path}
        title={(source ? source.display + '/' : '') + path}
        language={languageFor(path)}
        load={load}
        save={save}
        backTo={archiveDocPath(sourceId, path)}
        onSaved={onSaved}
        preview={kindOfPath(path) === 'markdown' ? preview : undefined}
        diskMtimeMs={list.entries?.find((e) => e.path === path)?.mtimeMs}
      />
    </EditorScreen>
  );
}
