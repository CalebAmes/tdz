import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import type { AgentDetail } from '../../../shared/api.ts';
import { ApiError, deleteFile, errorText, getAgentDetail, readFile, writeFile } from '../api.ts';
import { usePageTitle } from '../hooks/usePageTitle.ts';
import { agentPagePath, baseName, filePagePath, joinPath, skillOfFile } from '../lib/agents.ts';
import { displayPath } from '../lib/sessionState.ts';
import { useAgents } from '../stores/agents.tsx';
import { useSessions } from '../stores/sessions.tsx';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { useToast } from '../components/Toaster.tsx';
import { EditorScreen } from '../components/editor/EditorScreen.tsx';
import { FileEditor } from '../components/editor/FileEditor.tsx';
import type { EditorFile } from '../components/editor/FileEditor.tsx';
import { NewFileDialog, SkillFiles } from '../components/editor/SkillFiles.tsx';
import { languageFor } from '../components/editor/language.ts';

/**
 * /agents/edit?path=<absolute file>&agent=<agent folder>: the editor for one of the person's own
 * files, where it is. `agent` is the page it was opened from: BACK returns there, and its cascade
 * tells us whether the file sits in a skill folder (which then gets its file list).
 */
export function AgentFilePage() {
  const [params] = useSearchParams();
  const path = params.get('path');
  const agent = params.get('agent');
  const navigate = useNavigate();
  const notify = useToast();
  const { home } = useSessions();
  const { refresh } = useAgents();
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [addingFile, setAddingFile] = useState(false);
  const [deletingFile, setDeletingFile] = useState(false);
  // the editor's own "navigate, but ask first when there are unsaved edits", for the dialogs of this page
  const go = useRef<(to: string) => void>(navigate);

  const loadDetail = useCallback(
    (signal?: AbortSignal) => {
      if (!agent) return;
      getAgentDetail(agent, signal)
        .then(setDetail)
        .catch(() => {
          // the editor works without it: no file list, and the server still decides what may be written
        });
    },
    [agent],
  );
  useEffect(() => {
    const aborter = new AbortController();
    loadDetail(aborter.signal);
    return () => aborter.abort();
  }, [loadDetail]);

  const load = useCallback(
    async (signal: AbortSignal): Promise<EditorFile | null> => {
      try {
        const { file, content } = await readFile(path ?? '', signal);
        return { content, mtimeMs: file.mtimeMs, size: file.size, display: file.display, linkTo: file.realPath !== file.path ? displayPath(file.realPath, home) : undefined };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null; // not written yet: saving creates it
        throw err;
      }
    },
    [path, home],
  );
  const save = useCallback((content: string, expectedMtimeMs: number | undefined) => writeFile(path ?? '', content, expectedMtimeMs), [path]);
  // the lists show sizes and descriptions (SKILL.md front matter) that a save may have changed
  const onSaved = useCallback(() => {
    loadDetail();
    void refresh();
  }, [loadDetail, refresh]);

  usePageTitle(path ? 'Editing ' + baseName(path) : null);

  if (!path || !path.startsWith('/')) return <Navigate to="/agents" replace />;

  const skill = detail ? skillOfFile(detail.levels, path) : null;
  const isSkillMain = skill !== null && path === joinPath(skill.dir, 'SKILL.md');

  async function createFile(name: string) {
    if (!skill) return;
    const target = joinPath(skill.dir, name);
    await writeFile(target, '', 0);
    setAddingFile(false);
    loadDetail(); // the file list has a new entry
    go.current(filePagePath(target, agent));
  }

  async function deleteThisFile() {
    setDeletingFile(false);
    if (!skill || !path) return;
    try {
      await deleteFile(path);
      loadDetail(); // the file list has one entry less
      navigate(filePagePath(joinPath(skill.dir, 'SKILL.md'), agent), { replace: true });
    } catch (err) {
      notify('Delete failed — ' + errorText(err));
    }
  }

  return (
    <EditorScreen>
      <FileEditor
        key={path}
        title={displayPath(path, home)}
        language={languageFor(path)}
        load={load}
        save={save}
        onSaved={onSaved}
        backTo={agent ? agentPagePath(agent) : '/agents'}
        side={
          skill
            ? (guardedGo) => {
                go.current = guardedGo;
                return <SkillFiles skill={skill} current={path} onOpen={(p) => guardedGo(filePagePath(p, agent))} onNewFile={() => setAddingFile(true)} />;
              }
            : undefined
        }
        actions={
          skill && !isSkillMain && skill.editable ? (
            <Button size="sm" variant="danger" onClick={() => setDeletingFile(true)} title="Move this file to the trash">
              Delete
            </Button>
          ) : undefined
        }
      />
      {addingFile && skill && <NewFileDialog skill={skill} onCreate={createFile} onClose={() => setAddingFile(false)} />}
      {deletingFile && (
        <ConfirmDialog title="Delete file" confirmLabel="Delete" onCancel={() => setDeletingFile(false)} onConfirm={() => void deleteThisFile()}>
          <p>
            Remove <strong className="mono">{baseName(path)}</strong> from the skill folder? It is moved to TDZ's trash, not deleted for good.
          </p>
        </ConfirmDialog>
      )}
    </EditorScreen>
  );
}
