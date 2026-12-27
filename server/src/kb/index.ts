// Knowledge bases ("Archive"), put together: which folders they are, and their documents.
import type { Discovery } from "../context/discovery.ts";
import type { Places } from "../context/places.ts";
import type { Roots } from "../context/roots.ts";
import type { Scope } from "../context/scope.ts";
import type { ContextSettingsStore } from "../context/settings.ts";
import type { Db } from "../db/database.ts";
import { createKbSourceStore } from "../db/kb-sources.ts";
import type { Trash } from "../disk.ts";
import { createKbIndex } from "./doc-index.ts";
import { createKbDocuments } from "./documents.ts";
import { createKbIds } from "./ids.ts";
import { createKbSources } from "./sources.ts";

export type KbDeps = {
  db: Db;
  places: Places;
  roots: Roots;
  discovery: Discovery;
  scope: Scope;
  settings: ContextSettingsStore;
  trash: Trash;
  home: string;
  /** Called after a knowledge-base folder was created (the agent listing shows whether a folder has one). */
  changed: () => void;
  log?: (message: string) => void;
};

export type Kb = ReturnType<typeof createKb>;

export function createKb(deps: KbDeps) {
  const store = createKbSourceStore(deps.db);
  const index = createKbIndex();
  const sources = createKbSources({ ...deps, store, ids: createKbIds(deps.db), index });
  const documents = createKbDocuments({ sources, index, scope: deps.scope, trash: deps.trash });
  return {
    sources,
    documents,
    /** The registered stand-alone folders that count: part of what the scope rule lets in. */
    standalonePaths: sources.registeredPaths,
  };
}
