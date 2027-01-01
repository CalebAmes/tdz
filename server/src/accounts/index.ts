// The accounts: which there are, adding and forgetting them, and what a command needs to run in one.
// See "Accounts" in shared/api.ts.
import { ACCOUNT_NAME_MAX } from "../../../shared/api.ts";
import type { Account, AccountPlan, UsageCli } from "../../../shared/api.ts";
import type { AccountRow, AccountStore } from "../db/accounts.ts";
import { ApiFailure, badInput, notFound, wrongState } from "../errors.ts";
import { cleanName } from "../names.ts";
import { displayPath } from "../paths.ts";
import { loginShell } from "../sessions/command.ts";
import { findsConversation, freeFolder, isOwnFolder, linkMissing, makeFolder, shares } from "./folder.ts";
import { setupLines } from "./variables.ts";

/** For added accounts; none is a CLI's own color or one that says how a session is doing. */
const PALETTE = ["#6fa8ff", "#b694f0", "#e8d66b", "#57c8d6", "#e08fd0"];

/** The CLI's own sign-in, as a command. Codex has none here: no account can be added for it yet. */
const SIGN_IN: Partial<Record<UsageCli, string>> = { claude: "claude auth login" };
/** Is this command a CLI's sign-in and nothing else? */
export const isSignIn = (command: string) => Object.values(SIGN_IN).includes(command);

export type AccountsDeps = {
  store: AccountStore;
  home: string;
  /** The environment sessions inherit: it names the shell the lines in front of a command are for. */
  env: NodeJS.ProcessEnv;
  log: (message: string) => void;
};

export type Accounts = ReturnType<typeof createAccounts>;

export function createAccounts({ store, home, env, log }: AccountsDeps) {
  const listeners = new Set<() => void>();
  let all = store.all();
  const changed = () => {
    all = store.all();
    listeners.forEach((listener) => listener());
  };

  const toAccount = ({ configDir, ...rest }: AccountRow): Account => ({ ...rest, folder: configDir, display: configDir === null ? null : displayPath(configDir, home) });
  const find = (id: string) => all.find((account) => account.id === id) ?? null;
  function must(id: string): AccountRow {
    const account = find(id);
    if (!account) throw notFound("account");
    return account;
  }

  function parseName(value: unknown, cli: UsageCli, own?: string): string {
    const name = typeof value === "string" ? cleanName(value) : "";
    if (!name) throw badInput("give the account a name");
    if (name.length > ACCOUNT_NAME_MAX) throw badInput(`name is longer than ${ACCOUNT_NAME_MAX} characters`);
    if (all.some((other) => other.cli === cli && other.id !== own && other.name.toLowerCase() === name.toLowerCase())) throw badInput(`there is an account called ${name} already`);
    return name;
  }

  function parseBody(body: unknown): Record<string, unknown> {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
    return body as Record<string, unknown>;
  }

  return {
    find,
    /** As they are used inside the server. */
    rows: (): readonly AccountRow[] => all,
    list: (): Account[] => all.map(toAccount),
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    plan(name: unknown): AccountPlan {
      return { display: displayPath(freeFolder(home, typeof name === "string" ? cleanName(name) : ""), home), shares: shares(home) };
    },

    add(body: unknown): Account {
      const { cli, name: typed, share } = parseBody(body);
      if (cli !== "claude") throw badInput("only Claude Code accounts can be added");
      if (typeof share !== "boolean") throw badInput("share must be true or false");
      const name = parseName(typed, cli);
      const color = PALETTE.find((candidate) => !all.some((other) => other.color === candidate)) ?? PALETTE[all.length % PALETTE.length]!;
      let configDir: string;
      try {
        configDir = makeFolder(home, name, share);
      } catch (err) {
        throw err instanceof ApiFailure ? err : new ApiFailure(500, "could not make the account's folder", (err as Error).message);
      }
      const added = store.insert({ cli, name, color, configDir, shared: share });
      changed();
      return toAccount(added);
    },

    rename(id: string, body: unknown): Account {
      const { cli } = must(id);
      store.rename(id, parseName(parseBody(body).name, cli, id));
      changed();
      return toAccount(must(id));
    },

    /** Forgets it; its folder stays. `inUse`: how many sessions run in it. */
    remove(id: string, inUse: number): void {
      const account = must(id);
      if (account.configDir === null) throw wrongState("this is the account the CLI itself uses; it cannot be removed");
      if (inUse > 0) throw wrongState(`${inUse === 1 ? "a session runs" : `${inUse} sessions run`} in this account; stop ${inUse === 1 ? "it" : "them"} first`);
      store.remove(id);
      changed();
    },

    /** The command that signs in to it. */
    signInCommand(id: string): { account: AccountRow; command: string } {
      const account = must(id);
      const command = SIGN_IN[account.cli];
      if (command === undefined) throw wrongState("TDZ does not start this CLI's sign-in; run it in a terminal");
      return { account, command };
    },

    /**
     * The account a command of `cli` runs in: the one asked for, else the first of `kept` (what the agent and the
     * profile keep) that is one of this CLI's, else the CLI's first. Null when no account is chosen for the command.
     */
    choose(cli: UsageCli | null, asked: unknown, kept: readonly (string | null)[]): string | null {
      if (asked !== undefined && asked !== null) {
        const account = typeof asked === "string" ? find(asked) : null;
        if (!account) throw badInput("unknown account");
        if (account.cli !== cli) throw badInput(`the account ${account.name} is not one for this command`);
        return account.id;
      }
      if (cli === null) return null;
      return kept.find((id) => id !== null && find(id)?.cli === cli) ?? all.find((account) => account.cli === cli)?.id ?? null;
    },

    /**
     * Why a conversation of `from` cannot go on in `to`, as a sentence; null when it can. `file`: where it is saved; null when nothing
     * was said in it yet, so that there is nothing to find.
     */
    moveProblem(from: string, to: string, file: string | null): string | null {
      const [old, next] = [must(from), must(to)];
      if (old.cli !== "claude" || next.cli !== "claude") return "Only Claude Code sessions can be switched.";
      if (next.configDir !== null && !isOwnFolder(next.configDir)) return `Its folder is gone: ${displayPath(next.configDir, home)}`;
      for (const account of [old, next]) if (account.configDir !== null && !account.shared) return `${account.name} keeps its conversations to itself.`;
      return file === null || findsConversation(home, next.configDir, file) ? null : "It does not have this conversation in its folder.";
    },

    /** The shell lines to put in front of a command that runs in this account. Refuses when that account is no longer there. */
    setup(id: string): string {
      const account = find(id);
      if (!account) throw wrongState("the account it ran in was removed; start a new session and choose another");
      if (account.configDir !== null) {
        if (!isOwnFolder(account.configDir)) throw wrongState(`the folder of the account ${account.name} is gone: ${displayPath(account.configDir, home)}`);
        if (account.shared) {
          try {
            linkMissing(home, account.configDir);
          } catch (err) {
            log(`account ${account.name}: could not link what is new in the first account: ${(err as Error).message}`);
          }
        }
      }
      const added = all.flatMap((other) => (other.cli === account.cli && other.configDir !== null ? [other.configDir] : []));
      return setupLines(account, added, home, loginShell(env));
    },
  };
}
