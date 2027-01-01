// What a command line says about which agent CLI it runs, for the server and the app alike.
import type { AgentKind, CliName, UsageCli } from "./api.ts";

const CLIS: readonly string[] = ["claude", "codex", "opencode"] satisfies CliName[];

/** The command's first word when it is a plain word ("claude" in "claude -r"), else null. */
export function firstWord(command: string): string | null {
  return /^[^\s'"\\$`;&|<>(){}*?!#~=]+(?=\s|$)/.exec(command)?.[0] ?? null;
}

/** Which of the agent CLIs a command runs, judged by its first word as the person wrote it ("claude -r", "/opt/bin/codex"); null for anything else. */
export function cliOf(command: string): CliName | null {
  const name = firstWord(command)?.split("/").at(-1) ?? "";
  return CLIS.includes(name) ? (name as CliName) : null;
}

/**
 * Whose accounts a command can be run in; null: no account is chosen for it. The command itself says so, or, when its
 * first word is something else ("cd x && claude"), the agent the person labeled it with.
 */
export function accountCliOf(command: string, agent: AgentKind): UsageCli | null {
  const cli = command === "" ? null : (cliOf(command) ?? agent);
  return cli === "claude" || cli === "codex" ? cli : null;
}
