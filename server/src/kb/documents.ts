// The documents of a knowledge base: listing, reading, saving, moving and deleting them in place,
// searching them, and finding the real file behind a raw address.
import { renameSync, rmdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { KbEntry, KbHit } from "../../../shared/api.ts";
import { assertUnchanged, diskFailure, parseContent, readText } from "../context/files.ts";
import type { Scope } from "../context/scope.ts";
import { locationOf, lstatOrNull, makeDirs, realPathOf, statOrNull, writeFileAtomic } from "../disk.ts";
import type { Trash } from "../disk.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { isInside } from "../paths.ts";
import { toEntry } from "./doc-index.ts";
import type { KbIndex } from "./doc-index.ts";
import { queryWords, searchDocs } from "./search.ts";
import type { FoundKb, KbSources } from "./sources.ts";
import { describeDocument } from "./text.ts";
import { isDocument, isEditable, isHiddenInside, isHiddenName, kindOf, MAX_DEPTH } from "./walk.ts";

const MAX_QUERY_CHARS = 500;
const MAX_NAME_BYTES = 255;

export type KbDocumentsDeps = {
  sources: Pick<KbSources, "find" | "resolve">;
  index: KbIndex;
  scope: Scope;
  trash: Trash;
};

function parseBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  return body as Record<string, unknown>;
}

/**
 * A path inside a knowledge base, as the API names it ("howto/deploy.md"): plain relative
 * segments — nothing hidden, nothing that climbs.
 */
function parseDocPath(value: unknown): string {
  if (typeof value !== "string" || value === "") throw badInput("a document path is required");
  if (value.includes("\0") || value.includes("\\")) throw badInput("the document path has characters that are not allowed");
  const segments = value.split("/");
  if (segments.length > MAX_DEPTH + 1) throw badInput("the document path is too deep");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") throw badInput('the document path must be relative to the knowledge base, without "..", "." or empty parts');
    if (isHiddenName(segment)) throw badInput("hidden files and folders, and the agent CLIs' settings files, are not part of a knowledge base");
    if (Buffer.byteLength(segment) > MAX_NAME_BYTES) throw badInput("a name in the document path is too long");
  }
  return value;
}

export type KbDocuments = ReturnType<typeof createKbDocuments>;

export function createKbDocuments(deps: KbDocumentsDeps) {
  const { index, scope, trash } = deps;
  const { find, resolve } = deps.sources;

  /**
   * A document path inside a knowledge base → the real place it names. It must pass the scope
   * rule like every path, and — stricter — stay inside this knowledge base: a link leading
   * elsewhere is refused even when "elsewhere" is another place TDZ may touch, and so is a link
   * leading to a file the knowledge base does not show under its own name.
   */
  function locate(source: FoundKb, value: unknown, options: { followLast?: boolean } = {}): { rel: string; real: string } {
    const rel = parseDocPath(value);
    const path = join(source.dir, ...rel.split("/"));
    let real: string;
    try {
      real = options.followLast === false ? locationOf(path) : realPathOf(path);
    } catch {
      throw badInput(`${rel} cannot be followed to a real file`);
    }
    if (!isInside(source.dir, real) || real === source.dir || !scope.reader().inScope(real)) throw badInput(`${rel} leads out of the knowledge base`);
    // The names on the way were judged as asked for; the file they lead to is judged as what it is
    // (a link with an innocent name to the opencode.json beside it, or into a dot-folder).
    if (isHiddenInside(source.dir, real)) throw badInput(`${rel} leads to a hidden file or one of the agent CLIs' settings files, which are not part of a knowledge base`);
    return { rel, real };
  }

  function entryOf(rel: string, real: string, content?: string): KbEntry {
    const stat = statOrNull(real);
    if (!stat?.isFile()) throw notFound("document");
    const kind = kindOf(rel);
    const described = content !== undefined && isDocument(kind) ? describeDocument(rel, kind, content) : { title: basename(rel), tags: [] };
    return { path: rel, kind, title: described.title, tags: described.tags, size: stat.size, mtimeMs: stat.mtimeMs };
  }

  function assertDocument(rel: string): void {
    if (!isDocument(kindOf(rel))) throw badInput(`${rel} is not a document TDZ can show as text`);
  }

  function assertEditable(rel: string): void {
    if (!isEditable(rel)) throw badInput(`${rel}: only .md, .html and .txt documents are written here`);
  }

  /**
   * After a file left `dir` (moved or deleted): the folders that are now empty go too, up to —
   * never including — the knowledge-base folder. rmdir only ever removes an empty folder, so a
   * folder with anything in it (a hidden file counts) ends the tidying.
   */
  function removeEmptyFolders(source: FoundKb, dir: string): void {
    for (let folder = dir; folder !== source.dir && isInside(source.dir, folder); folder = dirname(folder)) {
      try {
        rmdirSync(folder);
      } catch {
        return;
      }
    }
  }

  /** A document's text (for its title and tags), or nothing when it is too large or not text. */
  function textOf(real: string): string | undefined {
    try {
      return readText(real, basename(real));
    } catch {
      return undefined;
    }
  }

  return {
    async entries(id: string): Promise<KbEntry[]> {
      return (await index.docs(resolve(id).dir)).map(toEntry);
    },

    readDoc(id: string, path: unknown): { entry: KbEntry; content: string } {
      const { rel, real } = locate(resolve(id), path);
      assertDocument(rel);
      const content = readText(real, rel); // 404 when missing, and never opens what is not a regular file
      return { entry: entryOf(rel, real, content), content };
    },

    /** Creates or saves a document; through a link (inside the knowledge base) the real file is written. */
    saveDoc(id: string, body: unknown): KbEntry {
      const source = resolve(id);
      const { path, content, expectedMtimeMs } = parseBody(body);
      const { rel, real } = locate(source, path);
      assertEditable(rel);
      assertEditable(real);
      const text = parseContent(content);
      const current = statOrNull(real);
      if (current && !current.isFile()) throw badInput(`${rel} is ${current.isDirectory() ? "a folder" : "not a regular file"}`);
      assertUnchanged(expectedMtimeMs, current?.mtimeMs ?? 0, rel);
      try {
        makeDirs(dirname(real));
        writeFileAtomic(real, text);
      } catch (err) {
        throw diskFailure(err, `could not save ${rel}`);
      }
      index.invalidate(source.dir);
      return entryOf(rel, real, text);
    },

    /** A file of the knowledge base goes to the trash (a link: the link itself). */
    deleteDoc(id: string, path: unknown): void {
      const source = resolve(id);
      const { rel, real } = locate(source, path, { followLast: false });
      const found = lstatOrNull(real);
      if (!found) throw notFound("document");
      if (found.isDirectory()) throw badInput(`${rel} is a folder`);
      if (!found.isFile() && !found.isSymbolicLink()) throw badInput(`${rel} is not a regular file`);
      try {
        trash.put(real);
      } catch (err) {
        throw diskFailure(err, `could not move ${rel} to the trash`);
      }
      removeEmptyFolders(source, dirname(real));
      index.invalidate(source.dir);
    },

    /** Renames or moves a file inside its knowledge base. Never over something that exists. */
    move(id: string, body: unknown): KbEntry {
      const source = resolve(id);
      const input = parseBody(body);
      const from = locate(source, input.from, { followLast: false });
      const to = locate(source, input.to, { followLast: false });
      const found = lstatOrNull(from.real);
      if (!found) throw notFound("document");
      if (found.isDirectory()) throw badInput(`${from.rel} is a folder`);
      if (!found.isFile() && !found.isSymbolicLink()) throw badInput(`${from.rel} is not a regular file`);
      // A note or page stays one (notes.txt → notes.md is fine); anything else keeps its kind, so an image or a data file cannot become a page.
      if (isEditable(from.rel) ? !isEditable(to.rel) : kindOf(to.rel) !== kindOf(from.rel)) throw badInput(`${to.rel}: a ${extname(from.rel) || "file without extension"} file cannot be renamed to that type`);
      if (lstatOrNull(to.real)) throw wrongState(`${to.rel} already exists`);
      try {
        makeDirs(dirname(to.real));
        renameSync(from.real, to.real);
      } catch (err) {
        throw diskFailure(err, `could not move ${from.rel}`);
      }
      removeEmptyFolders(source, dirname(from.real));
      index.invalidate(source.dir);
      const real = realPathOf(to.real);
      return entryOf(to.rel, real, isDocument(kindOf(to.rel)) ? textOf(real) : undefined);
    },

    /** Documents containing every word of `query`, best first; in one knowledge base or in all. */
    async search(query: unknown, sourceId: unknown): Promise<KbHit[]> {
      if (typeof query !== "string") throw badInput("q must be given once");
      if (query.length > MAX_QUERY_CHARS) throw badInput("the search text is too long");
      if (sourceId !== undefined && typeof sourceId !== "string") throw badInput("source must be given once");
      const words = queryWords(query);
      if (words.length === 0) return [];
      const sources = sourceId === undefined || sourceId === "" ? find() : [resolve(sourceId)];
      const candidates = await Promise.all(sources.map(async (source) => ({ sourceId: source.id, sourceLabel: source.label, docs: await index.docs(source.dir) })));
      return searchDocs(words, candidates);
    },

    /** The real file behind a path of a knowledge base, for serving it raw; null when there is no such file to serve. */
    rawFile(id: string, path: string): string | null {
      try {
        const { real } = locate(resolve(id), path);
        return statOrNull(real)?.isFile() ? real : null;
      } catch {
        return null;
      }
    },
  };
}
