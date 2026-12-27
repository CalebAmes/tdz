// Which folders are knowledge bases: the kb folders found with the agents, and the folders the
// person registered on their own. Nothing about their content is stored — only the registered
// paths; ids are worked out from the real path (see ids.ts).
import { basename, dirname, join, relative, sep } from "node:path";
import type { KbRef, KbSource } from "../../../shared/api.ts";
import type { Discovery } from "../context/discovery.ts";
import { diskFailure } from "../context/files.ts";
import { findKbDir } from "../context/folder.ts";
import type { Places } from "../context/places.ts";
import type { Roots } from "../context/roots.ts";
import type { Scope } from "../context/scope.ts";
import type { ContextSettingsStore } from "../context/settings.ts";
import type { KbSourceRow, KbSourceStore } from "../db/kb-sources.ts";
import { isDir, lstatOrNull, makeDirs } from "../disk.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { cleanName } from "../names.ts";
import { displayPath, isInside } from "../paths.ts";
import { resolveCwd } from "../sessions/cwd.ts";
import type { KbIds } from "./ids.ts";
import { KB_ID_PATTERN } from "./ids.ts";
import type { KbIndex } from "./doc-index.ts";
import { isDocument } from "./walk.ts";

const LABEL_MAX = 60;
/** The list of knowledge bases is worked out at most this often: a page with twenty pictures asks twenty times. */
const FOUND_MS = 1000;

export type KbSourcesDeps = {
  store: KbSourceStore;
  ids: KbIds;
  index: KbIndex;
  /** Which folders may be a knowledge base of their own at all. */
  places: Places;
  roots: Roots;
  discovery: Discovery;
  scope: Scope;
  settings: ContextSettingsStore;
  home: string;
  /** Called after a knowledge-base folder was created (the agent listing shows whether a folder has one). */
  changed: () => void;
  log?: (message: string) => void;
};

/** A knowledge base as found, before its documents are counted. */
export type FoundKb = Omit<KbSource, "docs" | "updatedMs">;

function parseBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  return body as Record<string, unknown>;
}

export type KbSources = ReturnType<typeof createKbSources>;

export function createKbSources(deps: KbSourcesDeps) {
  const { store, ids, index, places, roots, discovery, scope, home } = deps;
  const shown = (path: string) => displayPath(path, home);
  const ignored = new Set<string>(); // registered folders already reported as no longer acceptable

  /**
   * Why a folder may not be registered as a knowledge base of its own; null when it may. Beyond
   * what holds for every anchor (places.ts): nothing hidden, and nothing inside a hidden folder at
   * any depth — "~/.config/opencode" and "~/.claude/projects" are other programs' settings and
   * records, and a knowledge base's files are served raw.
   */
  function standaloneProblem(dir: string): string | null {
    if (basename(dir).startsWith(".")) return "a hidden folder is not a knowledge base";
    const general = places.folderProblem(dir);
    if (general !== null) return general;
    const below = isInside(home, dir) ? relative(home, dir) : dir;
    const hidden = below.split(sep).find((part) => part.startsWith("."));
    return hidden === undefined ? null : `it is inside the hidden folder "${hidden}" (settings and records of other programs)`;
  }

  /**
   * The registered folders that count: those that still are places a knowledge base may be (the
   * rules may be stricter than when one was added, or the folder may have become a link to
   * somewhere else). The others are ignored — not listed, not in scope.
   */
  function registered(): KbSourceRow[] {
    return store.list().filter((row) => {
      const problem = standaloneProblem(row.path);
      if (problem !== null && !ignored.has(row.path)) deps.log?.(`the knowledge base ${row.path} is ignored: ${problem}`);
      if (problem !== null) ignored.add(row.path);
      return problem === null;
    });
  }
  /** Knowledge bases handed out in a cascade that the listing does not reach (deeper than the scan goes), by id. */
  const handedOut = new Map<string, string>();

  let remembered: { at: number; found: FoundKb[] } | null = null;

  /** Every knowledge base there is: those of the roots and the folders in and above them, then the registered ones. */
  function find(): FoundKb[] {
    if (remembered && Date.now() - remembered.at < FOUND_MS) return remembered.found;
    const found = new Map<string, FoundKb>();
    const add = (dir: string, rest: Pick<FoundKb, "label" | "scope" | "owner" | "ownerName">) => {
      if (!found.has(dir)) found.set(dir, { id: ids(dir), dir, display: shown(dir), ...rest });
    };
    const reader = scope.reader();
    const settings = deps.settings.get();
    for (const root of roots.list()) {
      for (const { dir, owner } of discovery.scan(root.path).kbs) {
        const name = owner === root.path ? root.label : basename(owner);
        add(dir, { label: name, scope: owner === root.path ? "root" : "agent", owner, ownerName: name });
      }
      for (const above of reader.chainAbove(root.path)) {
        const dir = findKbDir(above, { settings, inScope: reader.inScope });
        if (dir) add(dir, { label: basename(above) || above, scope: "agent", owner: above, ownerName: basename(above) || above });
      }
    }
    for (const row of registered()) add(row.path, { label: row.label ?? (basename(row.path) || row.path), scope: "standalone", owner: null, ownerName: null });
    for (const [id, dir] of handedOut) if (found.has(dir) || !isDir(dir)) handedOut.delete(id);
    index.keepOnly([...found.keys(), ...handedOut.values()]);
    remembered = { at: Date.now(), found: [...found.values()] };
    return remembered.found;
  }

  async function counted(source: FoundKb): Promise<KbSource> {
    const docs = (await index.docs(source.dir)).filter((doc) => isDocument(doc.kind));
    return { ...source, docs: docs.length, updatedMs: docs.reduce((newest, doc) => Math.max(newest, doc.mtimeMs), 0) };
  }

  /** The knowledge base with this id, or 404. */
  function resolve(id: string): FoundKb {
    if (!KB_ID_PATTERN.test(id)) throw notFound("knowledge base");
    const listed = find().find((source) => source.id === id);
    if (listed) return listed;
    // One that a cascade showed: still good while it is a knowledge-base folder the scope rule lets in.
    const dir = handedOut.get(id);
    const match = dir && isDir(dir) ? scope.reader().match(dir) : null;
    if (!dir || match?.kind !== "kb" || match.container !== dir) throw notFound("knowledge base");
    return { id, dir, display: shown(dir), label: basename(dirname(dir)), scope: "agent", owner: dirname(dir), ownerName: basename(dirname(dir)) };
  }

  return {
    find,
    resolve,
    /** The registered stand-alone folders that count: part of what the scope rule lets in. */
    registeredPaths: (): string[] => registered().map((row) => row.path),

    /** For the cascade: the knowledge base in `realDir` with its id and document count. */
    async ref(realDir: string): Promise<KbRef> {
      const id = ids(realDir);
      handedOut.set(id, realDir);
      const docs = (await index.docs(realDir)).filter((doc) => isDocument(doc.kind)).length;
      return { id, dir: realDir, display: shown(realDir), docs };
    },

    sources: (): Promise<KbSource[]> => Promise.all(find().map(counted)),

    /** Call when the set of knowledge bases may have changed (roots, settings, files TDZ wrote). */
    invalidate(): void {
      remembered = null;
      index.invalidate();
    },

    /** Registers an existing folder as a knowledge base of its own. */
    register(body: unknown): Promise<KbSource> {
      const input = parseBody(body);
      let label: string | null = null;
      if (input.label !== undefined && input.label !== null) {
        if (typeof input.label !== "string") throw badInput("label must be text");
        label = cleanName(input.label) || null;
        if (label && label.length > LABEL_MAX) throw badInput(`label is longer than ${LABEL_MAX} characters`);
      }
      const dir = resolveCwd(input.path, home);
      const problem = standaloneProblem(dir);
      if (problem) throw badInput(`${shown(dir)} cannot be a knowledge base: ${problem}`);
      const existing = find().find((source) => source.dir === dir);
      if (existing) throw wrongState(existing.scope === "standalone" ? `${shown(dir)} is already registered` : `${shown(dir)} is already the knowledge base of ${existing.ownerName}`);
      store.add(dir, label);
      remembered = null;
      return counted({ id: ids(dir), dir, display: shown(dir), label: label ?? basename(dir), scope: "standalone", owner: null, ownerName: null });
    },

    /** Forgets a registered knowledge base. Its files are not touched; those of agent folders cannot be forgotten. */
    unregister(id: string): void {
      const source = resolve(id);
      if (source.scope !== "standalone") throw wrongState(`${source.display} belongs to ${source.ownerName}; it is found there as long as the folder exists`);
      store.remove(source.dir);
      remembered = null;
    },

    /** Makes the knowledge-base folder of an agent folder (the first configured name), if it has none. */
    create(body: unknown): Promise<KbSource> {
      const input = parseBody(body);
      const levelDir = input.levelDir;
      if (typeof levelDir !== "string") throw badInput("levelDir is required");
      const target = scope.check(join(levelDir, deps.settings.get().kbDirs[0]!)); // refuses anything that is not an agent folder
      if (!isDir(levelDir)) throw notFound("folder");
      const reader = scope.reader();
      const existing = findKbDir(levelDir, { settings: deps.settings.get(), inScope: reader.inScope });
      if (existing) throw wrongState(`${shown(levelDir)} already has a knowledge base: ${shown(existing)}`);
      if (lstatOrNull(target.real)) throw wrongState(`${shown(target.path)} already exists`);
      try {
        makeDirs(target.real);
      } catch (err) {
        throw diskFailure(err, `could not create ${shown(target.path)}`);
      }
      deps.changed();
      remembered = null;
      const root = roots.rows().find((row) => row.path === levelDir);
      const name = root ? roots.view(root).label : basename(levelDir);
      handedOut.set(ids(target.real), target.real);
      return counted({ id: ids(target.real), dir: target.real, display: shown(target.real), label: name, scope: root ? "root" : "agent", owner: levelDir, ownerName: name });
    },
  };
}
