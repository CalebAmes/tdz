// Which CodeMirror mode a file gets. Kept apart from the editor component so pages that only need
// the type (or a test) do not pull CodeMirror in.
export type EditorLanguage = 'markdown' | 'json' | 'plain';

/** From the file name's extension; anything unknown is plain text. */
export function languageFor(path: string): EditorLanguage {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name.endsWith('.md') || name.endsWith('.markdown')) return 'markdown';
  if (name.endsWith('.json')) return 'json';
  return 'plain';
}
