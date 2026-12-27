// Footnotes — "as measured[^1]" in the text and "[^1]: on the Mac, in November" somewhere below —
// which marked does not read by itself. This teaches it the two forms and collects what it finds;
// markdown.ts sets the notes under the text, numbered in the order they are first referred to.
import type { MarkedExtension, Tokens } from 'marked';

export type Footnotes = {
  /** Labels in the order the text first refers to them. */
  order: string[];
  /** Label → the note, as HTML (its inline markdown rendered; not yet sanitised). */
  notes: Map<string, string>;
};

/** The class a reference is rendered with, and its address: "#fn-ref-3" = the third label of Footnotes.order. */
export const FOOTNOTE_REF_CLASS = 'kb-fnref';
export const FOOTNOTE_REF_HREF = '#fn-ref-';

const DEFINITION = /^\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?: {2,}|\t)[^\n]+)*)(?:\n+|$)/;
const REFERENCE = /^\[\^([^\]\s]+)\]/;

/**
 * The marked extension, and `begin`: call it before parsing a document to get the collection
 * that this parse fills (parsing is synchronous, one document at a time).
 */
export function footnoteExtension(): { extension: MarkedExtension; begin: () => Footnotes } {
  let found: Footnotes = { order: [], notes: new Map() };
  const extension: MarkedExtension = {
    extensions: [
      {
        name: 'footnoteDefinition',
        level: 'block',
        // tells the paragraph before it where to stop
        start: (src) => /^\[\^[^\]\s]+\]:/m.exec(src)?.index,
        tokenizer(src) {
          const match = DEFINITION.exec(src);
          if (!match) return undefined;
          const token: Tokens.Generic = { type: 'footnoteDefinition', raw: match[0], label: match[1] ?? '', tokens: [] };
          // continuation lines (indented) belong to the same note
          this.lexer.inline((match[2] ?? '').replace(/\n[ \t]+/g, ' '), token.tokens);
          return token;
        },
        renderer(token) {
          // the first definition of a label counts, as everywhere else in markdown
          if (!found.notes.has(token['label'] as string)) found.notes.set(token['label'] as string, this.parser.parseInline(token.tokens ?? []));
          return '';
        },
      },
      {
        name: 'footnoteReference',
        level: 'inline',
        start: (src) => {
          const at = src.indexOf('[^');
          return at === -1 ? undefined : at;
        },
        tokenizer(src) {
          const match = REFERENCE.exec(src);
          return match ? { type: 'footnoteReference', raw: match[0], label: match[1] ?? '' } : undefined;
        },
        renderer(token) {
          const label = token['label'] as string;
          let at = found.order.indexOf(label);
          if (at === -1) at = found.order.push(label) - 1;
          // the text is the raw form: it is what stays if no note with this label turns up
          return '<sup class="' + FOOTNOTE_REF_CLASS + '"><a href="' + FOOTNOTE_REF_HREF + (at + 1) + '">' + escapeHtml(token.raw) + '</a></sup>';
        },
      },
    ],
  };
  return {
    extension,
    begin: () => {
      found = { order: [], notes: new Map() };
      return found;
    },
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
