// Marking matches in text: the search results' snippets (ranges sent by the server) and the
// searched words inside an open document. Pure (unit-tested); the callers turn the pieces into
// <mark> elements, so no text is ever pasted into HTML here.

export type Piece = { text: string; marked: boolean };

/**
 * Cuts text into marked and unmarked pieces along [start, end) ranges. Ranges may come
 * unsorted, overlapping or out of bounds (a server on another version, a snippet cut short):
 * they are clamped and merged, and the text always comes back whole.
 */
export function markPieces(text: string, marks: readonly (readonly [number, number])[]): Piece[] {
  const ranges = marks
    .map(([start, end]) => [Math.max(0, Math.floor(start)), Math.min(text.length, Math.floor(end))] as [number, number])
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a[0] - b[0]);
  const pieces: Piece[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (end <= at) continue; // swallowed by the previous range
    const from = Math.max(start, at);
    if (from > at) pieces.push({ text: text.slice(at, from), marked: false });
    const last = pieces[pieces.length - 1];
    // touching ranges read as one mark
    if (last?.marked && from === at) last.text += text.slice(from, end);
    else pieces.push({ text: text.slice(from, end), marked: true });
    at = end;
  }
  if (at < text.length) pieces.push({ text: text.slice(at), marked: false });
  return pieces;
}

/** "Deploy  the thing" → ["deploy", "the", "thing"]: the words a search looks for (the server ANDs them, case-insensitively). */
export function searchWords(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

/** Where the words occur in the text, case-insensitively, as [start, end) ranges in reading order. */
export function findWords(text: string, words: readonly string[]): [number, number][] {
  const found: [number, number][] = [];
  const lower = text.toLowerCase();
  // lower-casing can change a string's length ("İ"); then positions would not line up — mark nothing
  if (lower.length !== text.length) return found;
  for (const word of words) {
    if (word === '') continue;
    for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + word.length)) found.push([at, at + word.length]);
  }
  return found.sort((a, b) => a[0] - b[0]);
}
