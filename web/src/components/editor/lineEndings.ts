// Line endings across the editor's boundary. CodeMirror holds a document as lines: it splits on
// "\r\n", "\r" and "\n" alike and joins with "\n", so what it gives back is always LF. A file
// that is CRLF throughout can be put back exactly as it was; one that mixes endings (or has lone
// carriage returns) cannot, and the person is told before they save.
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.

export type LineEnding =
  | 'lf' // every line break is "\n" (or there is none)
  | 'crlf' // every line break is "\r\n"
  | 'mixed'; // both kinds, or "\r" on its own: cannot be saved back byte for byte

const count = (text: string, part: string) => text.split(part).length - 1;

export function detectLineEnding(text: string): LineEnding {
  const crlf = count(text, '\r\n');
  const loneCr = count(text, '\r') - crlf;
  const loneLf = count(text, '\n') - crlf;
  if (loneCr > 0 || (crlf > 0 && loneLf > 0)) return 'mixed';
  return crlf > 0 ? 'crlf' : 'lf';
}

/** The text as the editor holds it: every line break a "\n". Exactly what CodeMirror's own splitting does. */
export const toEditorText = (text: string) => text.replace(/\r\n?/g, '\n');

/** The editor's text with the file's line ending put back. A mixed file is written with LF throughout. */
export const fromEditorText = (text: string, ending: LineEnding) => (ending === 'crlf' ? text.replace(/\n/g, '\r\n') : text);
