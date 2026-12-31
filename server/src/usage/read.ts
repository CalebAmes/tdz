// One reading of one account: which CLI is asked how, and what came of it.
import { join } from "node:path";
import type { UsageCli, UsageProblem, UsageReading } from "../../../shared/api.ts";
import { shellQuote } from "../sessions/command.ts";
import { CLAUDE_ARGS, onClaudeMessage } from "./claude.ts";
import { converse, readerEnv } from "./cli-process.ts";
import type { Exchange } from "./cli-process.ts";
import { CODEX_ARGS, beginCodex, onCodexMessage } from "./codex.ts";

/** An account a CLI is signed in to. */
export type Account = {
  id: string;
  cli: UsageCli;
  name: string;
  /** The folder its login lives in; null: the CLI's usual one, with no variable set. */
  configDir: string | null;
};

export type Answer = { reading: Omit<UsageReading, "at"> } | { problem: UsageProblem };

export type ReadOptions = {
  env: NodeJS.ProcessEnv;
  /** An empty folder of TDZ's own to run in. */
  cwd: string;
  /** The folder of the stand-in agents when they are to be asked, else null. */
  fakeAgentBin: string | null;
  signal: AbortSignal;
  timeoutMs?: Partial<Record<UsageCli, number>>;
};

const ASK: Record<UsageCli, Pick<Exchange<Answer>, "begin" | "onMessage"> & { args: string; timeoutMs: number }> = {
  claude: { args: CLAUDE_ARGS, onMessage: onClaudeMessage, timeoutMs: 45_000 },
  codex: { args: CODEX_ARGS, begin: beginCodex, onMessage: onCodexMessage, timeoutMs: 25_000 },
};
/** What a shell says about a command it cannot find. */
const NOT_FOUND = 127;

/** Per CLI, a process that would not end. Until it does, that CLI is not started again. */
const stuck = new Map<UsageCli, () => boolean>();

export async function readAccount(account: Account, options: ReadOptions): Promise<Answer> {
  const { cli } = account;
  if (stuck.get(cli)?.()) return failed("is still hanging from the last try");
  stuck.delete(cli);
  const { args, timeoutMs: usual, begin, onMessage } = ASK[cli];
  const timeoutMs = options.timeoutMs?.[cli] ?? usual;
  const env = readerEnv(options.env);
  if (options.fakeAgentBin !== null) env.FAKE_AGENT_NODE = process.execPath; // see sessionEnv
  const program = options.fakeAgentBin === null ? cli : shellQuote(join(options.fakeAgentBin, cli));
  const { result, leftover } = await converse(cli, { command: `${program} ${args}`, configDir: account.configDir, cwd: options.cwd, env, timeoutMs, signal: options.signal, begin, onMessage });
  if (leftover) stuck.set(cli, leftover);
  if (result === "timeout") return failed(`did not answer within ${Math.round(timeoutMs / 1000)} s`);
  if ("answer" in result) return result.answer;
  return result.code === NOT_FOUND ? { problem: { kind: "not-found", detail: null } } : failed("ended without an answer");
}

const failed = (detail: string): Answer => ({ problem: { kind: "failed", detail } });
