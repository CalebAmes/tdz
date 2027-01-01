// Profiles: named command templates ("claude · resume" = "claude -r").
import type { AgentKind, Profile, ProfileInput } from "../../../shared/api.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { randomId } from "../ids.ts";
import { cleanName } from "../names.ts";
import type { Db } from "./database.ts";

export const AGENT_KINDS: readonly AgentKind[] = ["claude", "codex", "opencode", "shell", "custom"];
const NAME_MAX = 60;
const COMMAND_MAX = 4000;

type Row = { id: string; name: string; agent: string; command: string; builtin: number; sort: number; account: string | null };
const toProfile = (row: Row): Profile => ({ id: row.id, name: row.name, agent: row.agent as AgentKind, command: row.command, builtin: row.builtin === 1, sort: row.sort, account: row.account });

export function parseAgentKind(value: unknown): AgentKind {
  if (typeof value === "string" && (AGENT_KINDS as readonly string[]).includes(value)) return value as AgentKind;
  throw badInput(`agent must be one of: ${AGENT_KINDS.join(", ")}`);
}

/** A command line as the person typed it: one line, trimmed. Empty is allowed (a plain shell). */
export function parseCommand(value: unknown): string {
  if (typeof value !== "string") throw badInput("command must be text");
  const command = value.trim();
  if (command.length > COMMAND_MAX) throw badInput(`command is longer than ${COMMAND_MAX} characters`);
  if (/[\0\r\n]/.test(command)) throw badInput("command must be a single line");
  return command;
}

function parseName(value: unknown): string {
  const name = typeof value === "string" ? cleanName(value) : "";
  if (!name) throw badInput("name must not be empty");
  if (name.length > NAME_MAX) throw badInput(`name is longer than ${NAME_MAX} characters`);
  return name;
}

function parseInput(body: unknown, partial: boolean): Partial<ProfileInput> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  const { name, agent, command, account } = body as Record<string, unknown>;
  const out: Partial<ProfileInput> = {};
  if (name !== undefined || !partial) out.name = parseName(name);
  if (agent !== undefined || !partial) out.agent = parseAgentKind(agent);
  if (command !== undefined || !partial) out.command = parseCommand(command);
  if (account !== undefined) {
    if (account !== null && typeof account !== "string") throw badInput("account must be an account's id, or null");
    out.account = account;
  }
  return out;
}

export type ProfileStore = ReturnType<typeof createProfileStore>;

export function createProfileStore(db: Db) {
  const byId = db.prepare("SELECT * FROM profiles WHERE id = ?");

  const find = (id: string): Profile | null => {
    const row = byId.get(id) as Row | undefined;
    return row ? toProfile(row) : null;
  };
  const get = (id: string): Profile => {
    const profile = find(id);
    if (!profile) throw notFound("profile");
    return profile;
  };

  const checked = (account: string | null | undefined): string | null => {
    if (typeof account === "string" && !db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(account)) throw badInput("unknown account");
    return account ?? null;
  };

  return {
    find,
    list(): Profile[] {
      return (db.prepare("SELECT * FROM profiles ORDER BY sort, name").all() as Row[]).map(toProfile);
    },
    create(body: unknown): Profile {
      const input = parseInput(body, false) as ProfileInput;
      const id = randomId();
      const next = db.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS sort FROM profiles").get() as { sort: number };
      db.prepare("INSERT INTO profiles (id, name, agent, command, builtin, sort, account) VALUES (?, ?, ?, ?, 0, ?, ?)").run(id, input.name, input.agent, input.command, next.sort, checked(input.account));
      return get(id);
    },
    update(id: string, body: unknown): Profile {
      const current = get(id);
      const next = { ...current, ...parseInput(body, true) };
      db.prepare("UPDATE profiles SET name = ?, agent = ?, command = ?, account = ? WHERE id = ?").run(next.name, next.agent, next.command, checked(next.account), id);
      return get(id);
    },
    /** Builtin profiles stay; sessions started from a deleted profile keep running and lose only the link. */
    remove(id: string): void {
      if (get(id).builtin) throw wrongState("built-in profiles cannot be deleted (they can be edited)");
      db.prepare("DELETE FROM profiles WHERE id = ?").run(id);
    },
  };
}
