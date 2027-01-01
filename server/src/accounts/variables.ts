// How a command is made to run in an account: a few lines of shell in front of it. They come after the person's own shell
// files, so nothing there can undo them, and they are part of the command, so they work the same inside tmux and no
// other tmux session sees them.
import { basename } from "node:path";
import type { UsageCli } from "../../../shared/api.ts";
import { SH_FAMILY, shellQuote } from "../sessions/command.ts";
import { pluginFolder } from "./folder.ts";

/** What decides which sign-in and whose things a CLI uses. `configDir` null: the CLI's usual folder, with no variable set. */
export type AccountPlace = { cli: UsageCli; configDir: string | null; shared: boolean };

const CONFIG_VARIABLE: Record<UsageCli, string> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" };
const PLUGIN_VARIABLE = "CLAUDE_CODE_PLUGIN_CACHE_DIR";

/** Nothing for a first account. */
export function variablesOf({ cli, configDir, shared }: AccountPlace, home: string): Record<string, string> {
  if (configDir === null) return {};
  return { [CONFIG_VARIABLE[cli]]: configDir, ...(shared && cli === "claude" ? { [PLUGIN_VARIABLE]: pluginFolder(home) } : {}) };
}

export const exportLines = (variables: Record<string, string>) => Object.entries(variables).map(([name, value]) => `export ${name}=${shellQuote(value)}\n`).join("");

/**
 * The lines for a command in `place`. `added`: the folders of all the accounts TDZ made for this CLI. A tmux server, or TDZ itself, that was
 * started from inside a session of one of them hands that one's folder on to everything it starts, so that is taken back
 * first; a folder the person set is theirs and stays. Without added accounts there are no lines at all.
 */
export function setupLines(place: AccountPlace, added: readonly string[], home: string, shell: string): string {
  const own = exportLines(variablesOf(place, home));
  if (added.length === 0 || !SH_FAMILY.has(basename(shell))) return own;
  const variable = CONFIG_VARIABLE[place.cli];
  return `case "\${${variable}-}" in ${added.map(shellQuote).join("|")}) unset ${variable} ${PLUGIN_VARIABLE} ;; esac\n${own}`;
}
