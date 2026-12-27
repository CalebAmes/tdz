// The index of one knowledge base: what is in the folder right now, with titles, tags and the
// text of every document — for the listing and for search. Agents write into these folders
// behind TDZ's back all the time, so the index is never trusted for long: before it is used it is
// compared with the folder (one stat per file, at most every couple of seconds) and only the
// files that changed are read again.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { KbEntry } from "../../../shared/api.ts";
import { describeDocument } from "./text.ts";
import { isDocument, walkKb } from "./walk.ts";
import type { KbFile } from "./walk.ts";

/** A folder is looked at again when its index is older than this. */
const REFRESH_MS = 2000;
/** Documents larger than this are listed but not read (the editor does not open them either). */
const MAX_DOC_BYTES = 1024 * 1024;
/** Text kept per knowledge base for search; documents beyond it are found by title only. */
const TEXT_BUDGET_CHARS = 24 * 1024 * 1024;
const READ_AT_ONCE = 16;

export type IndexedDoc = KbEntry & {
  /** Plain text for snippets, and the same lower-cased (same length, so positions agree) for matching; "" for what is not a document. */
  text: string;
  lower: string;
  lowerTitle: string;
};

/**
 * Lower case without changing the length of the string: the few characters whose lower-case
 * form is longer are left as they are, so a position found in the result is a position in the original.
 */
export function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (const char of text) {
    const folded = char.toLowerCase();
    out += folded.length === char.length ? folded : char;
  }
  return out;
}

async function indexFile(dir: string, file: KbFile, budget: { left: number }): Promise<IndexedDoc> {
  const entry: IndexedDoc = { ...file, title: file.path.split("/").at(-1)!, tags: [], text: "", lower: "", lowerTitle: "" };
  if (isDocument(file.kind) && file.size <= MAX_DOC_BYTES) {
    try {
      const described = describeDocument(file.path, file.kind, await readFile(join(dir, file.path), "utf8"));
      entry.title = described.title;
      entry.tags = described.tags;
      if (described.text.length <= budget.left) {
        budget.left -= described.text.length;
        entry.text = described.text;
        entry.lower = foldCase(described.text);
      }
    } catch {
      // gone or unreadable since it was listed: it stays in the list under its file name until the next look
    }
  }
  entry.lowerTitle = foldCase(entry.title);
  return entry;
}

export type KbIndex = ReturnType<typeof createKbIndex>;

export function createKbIndex(now: () => number = Date.now) {
  type State = { docs: Map<string, IndexedDoc>; checkedAt: number; refreshing: Promise<void> | null; /** Set by invalidate(): a look that is under way may already have passed the change. */ stale: boolean };
  const states = new Map<string, State>();

  async function refresh(dir: string, state: State): Promise<void> {
    state.stale = false;
    const files = walkKb(dir);
    const next = new Map<string, IndexedDoc>();
    const budget = { left: TEXT_BUDGET_CHARS };
    const changed: KbFile[] = [];
    for (const file of files) {
      const known = state.docs.get(file.path);
      if (known && known.size === file.size && known.mtimeMs === file.mtimeMs) {
        next.set(file.path, known);
        budget.left -= known.text.length;
      } else changed.push(file);
    }
    for (let at = 0; at < changed.length; at += READ_AT_ONCE) {
      const batch = await Promise.all(changed.slice(at, at + READ_AT_ONCE).map((file) => indexFile(dir, file, budget)));
      for (const doc of batch) next.set(doc.path, doc);
    }
    // walkKb lists in path order; keep that order whatever was read when
    state.docs = new Map(files.map((file) => [file.path, next.get(file.path)!]));
    state.checkedAt = state.stale ? -Infinity : now();
  }

  return {
    /** The documents and other files of the knowledge base at `dir` (a real path), in path order, at most a couple of seconds old. */
    async docs(dir: string): Promise<IndexedDoc[]> {
      let state = states.get(dir);
      if (!state) states.set(dir, (state = { docs: new Map(), checkedAt: -Infinity, refreshing: null, stale: false }));
      if (now() - state.checkedAt >= REFRESH_MS) {
        const current = state;
        // One look at a time per folder; everyone who asks meanwhile waits for the same one.
        current.refreshing ??= refresh(dir, current).finally(() => {
          current.refreshing = null;
        });
        await current.refreshing;
      }
      return [...state.docs.values()];
    },
    /** After TDZ itself wrote into `dir` (or anywhere, without an argument): look again on next use. */
    invalidate(dir?: string): void {
      for (const [key, state] of states) {
        if (dir !== undefined && key !== dir) continue;
        state.checkedAt = -Infinity;
        state.stale = true;
      }
    },
    /** Forgets the indexes of folders that are no longer knowledge bases. */
    keepOnly(dirs: Iterable<string>): void {
      const keep = new Set(dirs);
      for (const key of states.keys()) if (!keep.has(key)) states.delete(key);
    },
  };
}

export const toEntry = ({ path, kind, title, tags, size, mtimeMs }: IndexedDoc): KbEntry => ({ path, kind, title, tags, size, mtimeMs });
