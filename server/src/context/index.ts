// Agents in place, put together: the settings, the roots, the scope rule, discovery, and the
// services behind the agents, files and skills endpoints.
import type { KbRef, Session } from "../../../shared/api.ts";
import { createAgentMetaStore } from "../db/agent-meta.ts";
import { createAgentRootStore } from "../db/agent-roots.ts";
import type { Db } from "../db/database.ts";
import type { Accounts } from "../accounts/index.ts";
import type { ProfileStore } from "../db/profiles.ts";
import type { Trash } from "../disk.ts";
import { createAgents } from "./agents.ts";
import { createDiscovery } from "./discovery.ts";
import { createFiles } from "./files.ts";
import { createMcp } from "./mcp.ts";
import { createPlaces } from "./places.ts";
import { createRoots } from "./roots.ts";
import { createScope } from "./scope.ts";
import { createContextSettingsStore } from "./settings.ts";
import { createSkills } from "./skills.ts";

export type ContextDeps = {
  db: Db;
  profiles: ProfileStore;
  accounts: Pick<Accounts, "find">;
  trash: Trash;
  /** What "~" means: the server's home directory, or a stand-in under test. */
  home: string;
  /** TDZ's own folder and data directory (never agent roots). */
  tdzRoot: string;
  dataDir: string;
  /** Agent roots and knowledge bases may also lie outside the home directory (see places.ts). */
  allowOutsideHome: boolean;
  sessions: () => Session[];
  /** Knowledge bases registered on their own: part of what the scope rule lets in. */
  standaloneKbs: () => string[];
  kbRef: (realDir: string) => Promise<KbRef>;
  /** The server's environment (CODEX_HOME says where codex keeps its configuration); the process's own when absent. */
  env?: NodeJS.ProcessEnv;
  /** How long a scan for agents is good for (see Discovery); the default when absent. */
  scanCacheMs?: number;
  /** Told after TDZ changed something on disk, in addition to the agent listing being refreshed. */
  changed?: () => void;
  log: (message: string) => void;
};

export type Context = ReturnType<typeof createContext>;

export function createContext(deps: ContextDeps) {
  const { home, trash, profiles } = deps;
  const places = createPlaces({ home, tdzRoot: deps.tdzRoot, dataDir: deps.dataDir, allowOutsideHome: deps.allowOutsideHome });
  const settingsStore = createContextSettingsStore(deps.db, { places, home, log: deps.log });
  const meta = createAgentMetaStore(deps.db);
  // Everything below reads the disk afresh, except the agent listing: it is told when TDZ itself changes something.
  const changed = () => {
    discovery.invalidate();
    deps.changed?.();
  };
  const roots = createRoots({ store: createAgentRootStore(deps.db), places, home, changed, log: deps.log });
  const scope = createScope({ settings: settingsStore.get, roots: () => roots.rows().map((row) => row.path), standaloneKbs: deps.standaloneKbs, places, home });
  const discovery = createDiscovery({ settings: settingsStore.get, reader: scope.reader, cacheMs: deps.scanCacheMs, log: deps.log });
  const agents = createAgents({ roots, meta, profiles, accounts: deps.accounts, settings: settingsStore, scope, discovery, home, sessions: deps.sessions, kbRef: deps.kbRef, mcp: createMcp({ home, env: deps.env, log: deps.log }) });
  const files = createFiles({ scope, settings: settingsStore, trash, home, changed });
  const skills = createSkills({ scope, settings: settingsStore, roots, trash, home, changed });

  return {
    settings: {
      get: settingsStore.get,
      set(body: unknown) {
        const next = settingsStore.set(body);
        changed();
        return next;
      },
    },
    places,
    roots,
    scope,
    discovery,
    agents,
    files,
    skills,
  };
}
