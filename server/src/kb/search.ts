// Search over indexed documents: every word of the query must occur (ignoring case) in the
// title or the text; title matches rank first, then the number of occurrences.
import type { KbHit } from "../../../shared/api.ts";
import { foldCase } from "./doc-index.ts";
import type { IndexedDoc } from "./doc-index.ts";
import { isDocument } from "./walk.ts";

const MAX_HITS = 50;
const MAX_WORDS = 8;
const MAX_WORD_CHARS = 64;
const SNIPPET_CHARS = 240;
/** How much of the snippet comes before the first match. */
const SNIPPET_LEAD = 60;

/** The query as lower-cased words; [] when there is nothing to search for. */
export function queryWords(query: string): string[] {
  const words = foldCase(query).split(/\s+/).filter(Boolean).map((word) => word.slice(0, MAX_WORD_CHARS));
  return [...new Set(words)].slice(0, MAX_WORDS);
}

/** How often `word` occurs in `haystack`, and where first (-1: nowhere). */
function occurrences(haystack: string, word: string): { count: number; first: number } {
  const first = haystack.indexOf(word);
  let count = 0;
  for (let at = first; at >= 0; at = haystack.indexOf(word, at + word.length)) count++;
  return { count, first };
}

/** About SNIPPET_CHARS of `text` around `first`, cut at word boundaries where possible, with the matches inside it. */
function snippetAround(doc: IndexedDoc, words: string[], first: number): Pick<KbHit, "snippet" | "marks"> {
  const { text, lower } = doc;
  let start = Math.max(0, first - SNIPPET_LEAD);
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < first) start = space + 1;
  }
  let end = Math.min(text.length, start + SNIPPET_CHARS);
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > start + SNIPPET_CHARS / 2) end = space;
  }
  const ranges: [number, number][] = [];
  for (const word of words) {
    for (let at = lower.indexOf(word, start); at >= 0 && at + word.length <= end; at = lower.indexOf(word, at + word.length)) ranges.push([at - start, at - start + word.length]);
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const marks: [number, number][] = [];
  for (const range of ranges) {
    const last = marks.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]); // overlapping words: one mark
    else marks.push(range);
  }
  return { snippet: text.slice(start, end), marks };
}

export type Candidate = { sourceId: string; sourceLabel: string; docs: IndexedDoc[] };

/** The best MAX_HITS documents for `words` (from queryWords) across the given knowledge bases. */
export function searchDocs(words: string[], sources: Candidate[]): KbHit[] {
  if (words.length === 0) return [];
  const matches: { source: Candidate; doc: IndexedDoc; inTitle: number; count: number; first: number }[] = [];
  for (const source of sources) {
    docs: for (const doc of source.docs) {
      if (!isDocument(doc.kind)) continue;
      let inTitle = 0;
      let count = 0;
      let first = -1;
      for (const word of words) {
        const title = occurrences(doc.lowerTitle, word);
        const text = occurrences(doc.lower, word);
        if (title.count === 0 && text.count === 0) continue docs;
        if (title.count > 0) inTitle++;
        count += title.count + text.count;
        if (text.first >= 0 && (first < 0 || text.first < first)) first = text.first;
      }
      matches.push({ source, doc, inTitle, count, first });
    }
  }
  matches.sort((a, b) => b.inTitle - a.inTitle || b.count - a.count || (a.doc.path < b.doc.path ? -1 : a.doc.path > b.doc.path ? 1 : 0));
  // Only what is shown gets a snippet: cutting one out of every matching document would cost more than the search.
  return matches.slice(0, MAX_HITS).map(({ source, doc, first }) => ({ sourceId: source.sourceId, sourceLabel: source.sourceLabel, path: doc.path, title: doc.title, ...snippetAround(doc, words, Math.max(first, 0)) }));
}
