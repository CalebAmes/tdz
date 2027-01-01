// The editor in the app's own print: ink background, bone text, a red cursor, red-washed
// selection, JetBrains Mono. Colours are the CSS tokens themselves (CodeMirror takes any CSS
// value), so a token change reaches the editor without touching this file.
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const base = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'var(--bg-0)', color: 'var(--text)' },
    '.cm-scroller': {
      fontFamily: 'var(--font-mono)',
      fontSize: 'var(--editor-font-size)',
      lineHeight: '1.55',
      overflow: 'auto',
      overscrollBehavior: 'contain',
    },
    '.cm-content': { padding: 'var(--sp-3) 0', caretColor: 'var(--red)' },
    '.cm-line': { padding: '0 var(--sp-3)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--red)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'rgb(var(--red-rgb) / 0.32)',
    },
    '.cm-activeLine': { backgroundColor: 'rgb(var(--text-rgb) / 0.035)' },
    '.cm-matchingBracket': { backgroundColor: 'rgb(var(--pink-rgb) / 0.25)', outline: 'none' },
    '.cm-specialChar': { color: 'var(--amber)' },
    '.cm-placeholder': { color: 'var(--text-faint)', fontStyle: 'normal' },
  },
  { dark: true },
);

// Markdown reads like print: headings in bone, emphasis as it is, links and code in the accents.
// JSON: keys pink, strings bone, numbers amber, comments faint.
const highlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--text)', fontWeight: '700' },
  { tag: tags.heading1, color: 'var(--trim)', fontWeight: '700' },
  { tag: tags.processingInstruction, color: 'var(--trim)' }, // the "#" of a heading, list bullets
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--pink)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--pink)' },
  { tag: tags.monospace, color: 'var(--rose)' },
  { tag: tags.quote, color: 'var(--text-dim)' },
  { tag: tags.contentSeparator, color: 'var(--text-faint)' },
  { tag: tags.propertyName, color: 'var(--pink)' },
  { tag: tags.string, color: 'var(--text)' },
  { tag: tags.number, color: 'var(--amber)' },
  { tag: [tags.bool, tags.null, tags.keyword], color: 'var(--steel)' },
  { tag: tags.comment, color: 'var(--text-faint)', fontStyle: 'italic' },
  { tag: tags.invalid, color: 'var(--danger)' },
  { tag: tags.meta, color: 'var(--text-dim)' },
]);

export const editorTheme = [base, syntaxHighlighting(highlight)];
