// Agent roots as the API shows them, and the rules for registering one.
import { basename } from "node:path";
import type { AgentRoot } from "../../../shared/api.ts";
import type { AgentRootStore, RootRow } from "../db/agent-roots.ts";
import { isDir } from "../disk.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { cleanName } from "../names.ts";
import { displayPath, isInside } from "../paths.ts";
import { resolveCwd } from "../sessions/cwd.ts";
import type { Places } from "./places.ts";

const LABEL_MAX = 60;

export type RootsDeps = {
  store: AgentRootStore;
  /** Which folders may be a root at all. */
  places: Places;
  home: string;
  /** Called after the set of roots changed. */
  changed: () => void;
  log?: (message: string) => void;
};

function parseBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  return body as Record<string, unknown>;
}

/** A label as typed → cleaned; null ("use the folder name") when nothing visible is left. */
function parseLabel(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw badInput("label must be text");
  const label = cleanName(value);
  if (label.length > LABEL_MAX) throw badInput(`label is longer than ${LABEL_MAX} characters`);
  return label || null;
}

export type Roots = ReturnType<typeof createRoots>;

export function createRoots(deps: RootsDeps) {
  const { store, places } = deps;
  const ignored = new Set<string>(); // roots already reported as no longer acceptable, by id

  /**
   * A stored root still counts only while it is a place a root may be — the rules may have become
   * stricter since it was added, or the folder may have become a link to somewhere else. One that
   * does not is ignored (nothing in it is listed or in scope); it stays in the list, as missing,
   * so that it can be removed.
   */
  function usable(row: RootRow): boolean {
    const problem = places.folderProblem(row.path);
    if (problem === null) return true;
    if (!ignored.has(row.id)) deps.log?.(`the agent root ${row.path} is ignored: ${problem}`);
    ignored.add(row.id);
    return false;
  }
  const view = (row: RootRow): AgentRoot => ({ id: row.id, path: row.path, display: displayPath(row.path, deps.home), label: row.label ?? (basename(row.path) || row.path), exists: isDir(row.path) && usable(row), addedAt: row.addedAt });

  function must(id: string): RootRow {
    const row = store.find(id);
    if (!row) throw notFound("agent root");
    return row;
  }

  return {
    /** The roots that count (see usable). */
    rows: (): RootRow[] => store.list().filter(usable),
    /** Every stored root, for showing and removing. */
    list: (): AgentRoot[] => store.list().map(view),
    view,

    /** The root a path lies in (or is), if any. */
    containing(path: string): RootRow | null {
      return store.list().find((row) => isInside(row.path, path) && usable(row)) ?? null;
    },

    add(body: unknown): AgentRoot {
      const input = parseBody(body);
      const label = parseLabel(input.label);
      // As the OS spells it, links followed: one folder is one root however it was typed, and
      // sessions started from it get the same working directory the person's own shell reports.
      const path = resolveCwd(input.path, deps.home);
      const problem = places.folderProblem(path);
      if (problem) throw badInput(`${displayPath(path, deps.home)} cannot be an agent root: ${problem}`);
      for (const other of store.list()) {
        if (other.path === path) throw wrongState(`${displayPath(path, deps.home)} is already an agent root`);
        if (isInside(other.path, path)) throw wrongState(`${displayPath(path, deps.home)} is inside the agent root ${displayPath(other.path, deps.home)}; its folders are found from there`);
        if (isInside(path, other.path)) throw wrongState(`${displayPath(path, deps.home)} is above the agent root ${displayPath(other.path, deps.home)}; remove that one first`);
      }
      const row = store.add(path, label);
      deps.changed();
      return view(row);
    },

    relabel(id: string, body: unknown): AgentRoot {
      const row = must(id);
      store.setLabel(row.id, parseLabel(parseBody(body).label));
      return view(must(id));
    },

    /**
     * Forgets the root. The folder is not touched — and neither is what TDZ remembers about the
     * folders below it (launch, note, colour, hidden): that is kept by path, costs nothing, and
     * is there again when the folder is registered again after a wrong tap.
     */
    remove(id: string): void {
      const row = must(id);
      store.remove(row.id);
      deps.changed();
    },
  };
}
