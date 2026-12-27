// The file API: reading and saving the person's text files where they are — instruction files,
// what is in skill folders, knowledge-base documents. Every path goes through the scope rule
// first; then the work is done on the real file, so a link stays a link.
import { readFileSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type { InstructionDoc, TextFile } from "../../../shared/api.ts";
import { DiskRefusal, isDir, lstatOrNull, makeDirs, realPathOf, statOrNull, writeFileAtomic } from "../disk.ts";
import type { Trash } from "../disk.ts";
import { ApiFailure, badInput, notFound, wrongState } from "../errors.ts";
import { isDocument, isEditable, isHiddenName, kindOf } from "../kb/walk.ts";
import { displayPath } from "../paths.ts";
import { readInstructions, SKILL_FILE } from "./folder.ts";
import type { InScope, Scope } from "./scope.ts";
import type { ContextSettingsStore } from "./settings.ts";

const MAX_FILE_BYTES = 1024 * 1024;

export type FilesDeps = {
  scope: Scope;
  settings: ContextSettingsStore;
  trash: Trash;
  home: string;
  /** Called after anything on disk was changed. */
  changed: () => void;
};

const tooLarge = (shown: string) => new ApiFailure(413, "too large", `${shown} is larger than 1 MB`);

/**
 * A file's text — or a refusal: when it is not a regular file (a pipe would never answer), when
 * it is too large (known from its size, before a byte is read), when it cannot be read, and when
 * it is not text (NUL bytes, or not UTF-8: saving it back would damage it).
 */
export function readText(real: string, shown: string): string {
  const stat = statOrNull(real);
  if (!stat) throw notFound("file");
  if (!stat.isFile()) throw badInput(`${shown} is not a regular file`);
  if (stat.size > MAX_FILE_BYTES) throw tooLarge(shown);
  let bytes: Buffer;
  try {
    bytes = readFileSync(real);
  } catch (err) {
    throw diskFailure(err, `could not read ${shown}`);
  }
  if (bytes.length > MAX_FILE_BYTES) throw tooLarge(shown); // it grew since the look
  const text = bytes.toString("utf8");
  if (bytes.includes(0) || !Buffer.from(text, "utf8").equals(bytes)) throw badInput(`${shown} is not a text file`);
  return text;
}

/** Content from a request, checked: text without NUL, at most 1 MB, and storable as it is. */
export function parseContent(value: unknown): string {
  if (typeof value !== "string") throw badInput("content must be text");
  if (value.includes("\0")) throw badInput("content must be text without NUL characters");
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > MAX_FILE_BYTES) throw new ApiFailure(413, "too large", "content is larger than 1 MB");
  // Half a surrogate pair cannot be written as UTF-8; it would silently come back as another character.
  if (bytes.toString("utf8") !== value) throw badInput("content has characters that cannot be stored (broken surrogate pairs)");
  return value;
}

/**
 * The optimistic lock: when the caller says which version it saw (`expected`, 0 for "it was not
 * there"), the file must still be that version.
 */
export function assertUnchanged(expected: unknown, currentMtimeMs: number, shown: string): void {
  if (expected === undefined || expected === null) return;
  if (typeof expected !== "number") throw badInput("expectedMtimeMs must be a number");
  if (expected !== currentMtimeMs) throw wrongState(`${shown} was changed by someone else since you opened it; reload it first`);
}

/** A failure of the disk itself (no permission, read-only, full) — or something TDZ declines to do to a file — as something the person can read; anything else is passed on. */
export function diskFailure(err: unknown, doing: string): unknown {
  if (err instanceof ApiFailure) return err;
  if (err instanceof DiskRefusal) return wrongState(`${doing}: ${err.message}`);
  const code = (err as NodeJS.ErrnoException).code;
  const known: Record<string, string> = { EACCES: "permission denied", EPERM: "not permitted", EROFS: "the disk is read-only", ENOSPC: "the disk is full", EEXIST: "something is already there", ENOTDIR: "a file is where a folder should be" };
  return code && known[code] ? wrongState(`${doing}: ${known[code]}`) : err;
}

export type Files = ReturnType<typeof createFiles>;

export function createFiles(deps: FilesDeps) {
  const { scope, trash, home } = deps;
  const shown = (path: string) => displayPath(path, home);

  function describe(target: Pick<InScope, "path" | "real">): TextFile {
    const stat = statOrNull(target.real);
    const base = { path: target.path, display: shown(target.path), realPath: target.real };
    if (!stat) return { ...base, size: 0, mtimeMs: 0, missing: true };
    if (!stat.isFile()) throw badInput(`${shown(target.path)} is ${stat.isDirectory() ? "a folder" : "not a regular file"}`);
    return { ...base, size: stat.size, mtimeMs: stat.mtimeMs };
  }

  /**
   * The scope rule, and on top of it what the file API is for. A skill folder is in scope as a
   * whole; here only the files inside one are. And a knowledge base is the same thing through
   * this door as through its own: no hidden files, only documents opened, only notes and pages written.
   */
  function checkFile(value: unknown, use: "read" | "write" | "remove"): InScope {
    const target = scope.check(value, { followLast: use !== "remove" });
    for (const [match, path] of [[target.given, target.path], [target.actual, target.real]] as const) {
      if ((match.kind === "skill" || match.kind === "global-skill") && match.container === path) throw badInput(`${shown(target.path)} is not a file inside a skill folder`);
      if (match.kind !== "kb") continue;
      if (relative(match.container, path).split(sep).some(isHiddenName)) throw badInput(`${shown(target.path)}: hidden files and folders are not part of a knowledge base`);
      if (use === "read" && !isDocument(kindOf(path))) throw badInput(`${shown(target.path)} is not a document TDZ can show as text`);
      if (use === "write" && !isEditable(path)) throw badInput(`${shown(target.path)}: in a knowledge base only .md, .html and .txt documents are written`);
    }
    return target;
  }

  /** Where a file that does not exist yet may be created: inside something that is already there. */
  function assertCreatable(target: InScope): void {
    const { kind, container } = target.actual;
    const needed = kind === "instructions" || kind === "global-instructions" ? dirname(target.real) : container;
    if (!isDir(needed)) throw badInput(`the folder ${shown(needed)} does not exist; TDZ creates files only inside agent folders, skills and knowledge bases that are there`);
  }

  return {
    read(value: unknown): { file: TextFile; content: string } {
      const target = checkFile(value, "read");
      const file = describe(target);
      if (file.missing) throw notFound("file");
      return { file, content: readText(target.real, shown(target.path)) };
    },

    /** Saves through links: the real file gets the new content (and keeps its permissions), the link stays. Creates the file if missing. */
    write(body: unknown): TextFile {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const { path, content, expectedMtimeMs } = body as Record<string, unknown>;
      const target = checkFile(path, "write");
      const text = parseContent(content);
      const current = describe(target);
      assertUnchanged(expectedMtimeMs, current.missing ? 0 : current.mtimeMs, shown(target.path));
      try {
        if (current.missing) {
          assertCreatable(target);
          makeDirs(dirname(target.real));
        }
        writeFileAtomic(target.real, text);
      } catch (err) {
        throw diskFailure(err, `could not save ${shown(target.path)}`);
      }
      deps.changed();
      return describe(target);
    },

    /** To the trash: a file, or a link (the link itself — what it points to stays). */
    remove(value: unknown): void {
      const target = checkFile(value, "remove");
      const found = lstatOrNull(target.real);
      if (!found) throw notFound("file");
      if (found.isDirectory()) throw badInput(`${shown(target.path)} is a folder`);
      if (!found.isFile() && !found.isSymbolicLink()) throw badInput(`${shown(target.path)} is not a regular file`);
      const { kind, container } = target.actual;
      if ((kind === "skill" || kind === "global-skill") && target.real === join(container, SKILL_FILE)) throw badInput("a skill is its SKILL.md; delete the skill instead");
      if (kind === "instructions" && found.isFile()) {
        // Links to it in the same folder would be left pointing at nothing.
        const dir = dirname(target.real);
        const links = deps.settings.get().instructionNames.filter((name) => {
          const other = join(dir, name);
          if (other === target.real || !lstatOrNull(other)?.isSymbolicLink()) return false;
          try {
            return realPathOf(other) === target.real;
          } catch {
            return false;
          }
        });
        if (links.length > 0) throw wrongState(`${links.join(" and ")} ${links.length === 1 ? "is a link" : "are links"} to ${basename(target.real)}; remove ${links.length === 1 ? "it" : "them"} first`);
      }
      try {
        trash.put(target.real);
      } catch (err) {
        throw diskFailure(err, `could not move ${shown(target.path)} to the trash`);
      }
      deps.changed();
    },

    /** Adds `name` next to the instruction file `target` as a relative link to it. Never overwrites. */
    link(body: unknown): InstructionDoc {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const input = body as Record<string, unknown>;
      const settings = deps.settings.get();
      if (typeof input.name !== "string" || !settings.instructionNames.includes(input.name)) throw badInput(`name must be one of: ${settings.instructionNames.join(", ")}`);
      const target = scope.check(input.target);
      if (target.given.kind !== "instructions") throw badInput("links are only made next to an agent folder's instruction file");
      if (!statOrNull(target.real)?.isFile()) throw notFound("file");
      const link = scope.check(join(dirname(target.path), input.name), { followLast: false });
      if (lstatOrNull(link.real)) throw wrongState(`${shown(link.path)} already exists`);
      try {
        symlinkSync(basename(target.path), link.real);
      } catch (err) {
        throw diskFailure(err, `could not create ${shown(link.path)}`);
      }
      deps.changed();
      const reader = scope.reader();
      const doc = readInstructions(dirname(target.path), { settings, home, inScope: reader.inScope }).find((candidate) => candidate.names.includes(input.name as string));
      if (!doc) throw new Error(`the link ${link.real} was made but does not read back as an instruction file`);
      return doc;
    },
  };
}
