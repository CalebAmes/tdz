// A CodeMirror 6 editor as a React component: one view for the life of the component, the
// document pushed in when it changes outside (a reload), every keystroke reported out.
import { useEffect, useRef } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab, undoDepth } from '@codemirror/commands';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { bracketMatching, indentOnInput } from '@codemirror/language';
import { Compartment, EditorState, Transaction } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, highlightSpecialChars, keymap, placeholder as placeholderOf } from '@codemirror/view';
import type { EditorLanguage } from './language.ts';
import { editorTheme } from './theme.ts';
import './CodeEditor.css';

export type CodeEditorProps = {
  /** The document. A new value that differs from what is on screen replaces it. Over an unedited editor (the file
   *  arriving, a quiet reload) that is not an undo step; over edits it is, so a reload can be taken back. */
  doc: string;
  language: EditorLanguage;
  onChange: (doc: string) => void;
  /** Cmd/Ctrl+S. */
  onSave: () => void;
  placeholder?: string;
  /** Focus the editor once it exists (desktop only: on a phone that would raise the keyboard unasked). */
  autoFocus?: boolean;
  className?: string;
};

function languageExtension(language: EditorLanguage): Extension {
  switch (language) {
    case 'markdown':
      return markdown();
    case 'json':
      return json();
    case 'plain':
      return [];
  }
}

export function CodeEditor({ doc, language, onChange, onSave, placeholder, autoFocus, className }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // the latest callbacks, so the view (created once) never calls a stale closure
  const callbacks = useRef({ onChange, onSave });
  callbacks.current = { onChange, onSave };
  const lang = useRef(new Compartment());
  // the placeholder changes with the page's state ("loading…", then what an empty file says)
  const hint = useRef(new Compartment());

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const state = EditorState.create({
      doc,
      extensions: [
        editorTheme,
        lang.current.of(languageExtension(language)),
        history(),
        drawSelection(),
        highlightSpecialChars(),
        highlightActiveLine(),
        bracketMatching(),
        indentOnInput(),
        EditorView.lineWrapping,
        EditorState.tabSize.of(2),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              callbacks.current.onSave();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
        }),
        hint.current.of(placeholder ? placeholderOf(placeholder) : []),
      ],
    });
    const v = new EditorView({ state, parent });
    view.current = v;
    if (autoFocus) v.focus();
    return () => {
      v.destroy();
      view.current = null;
    };
    // the document, the language and the placeholder are handled by the effects below; the rest never changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: lang.current.reconfigure(languageExtension(language)) });
  }, [language]);

  useEffect(() => {
    view.current?.dispatch({ effects: hint.current.reconfigure(placeholder ? placeholderOf(placeholder) : []) });
  }, [placeholder]);

  // An outside change (the file arriving, a reload) replaces the text; our own edits come back
  // through onChange equal to what is on screen, and are left alone. With nothing to undo yet the
  // replacement stays out of the history: otherwise the first Ctrl+Z after opening a file would
  // empty the editor, one save away from emptying the file.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current === doc) return;
    const pristine = undoDepth(v.state) === 0;
    v.dispatch({ changes: { from: 0, to: current.length, insert: doc }, annotations: pristine ? Transaction.addToHistory.of(false) : undefined });
  }, [doc]);

  return <div ref={host} className={['cmhost', className ?? ''].filter(Boolean).join(' ')} />;
}
