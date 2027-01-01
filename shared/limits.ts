// Which of an account's limits stops its sessions, and when that one resets. Read by the server, which waits for
// it, and by the web app, which offers it as a time. See "The clock" and "Usage" in api.ts.
//
// Imported by Node and the browser: no dependencies, erasable TypeScript only.
import type { ClockLimit, UsageLimit, UsageReading } from "./api.ts";

const SESSION = "Session";
const WEEK = "Week, all models";
/** (the CLI rounds; a limit it stops at may read a little less than all of it) */
const USED_UP = 99.5;

/** The limit one of Claude Code's messages is about ("You've hit your session limit · resets 3:45pm"): "session", "weekly", "Opus"; null when it names none. */
export const namedLimit = (message: string): string | null => /\bhit your ([^·|]{1,40}?) limit\b/i.exec(message)?.[1]?.toLowerCase() ?? null;

const isNamed = ({ name }: UsageLimit, named: string) => (named === "session" ? name === SESSION : named === "weekly" ? name === WEEK : name.toLowerCase().includes(named));
const resetAt = ({ resetsAt }: { resetsAt: string | null }) => (resetsAt === null ? Infinity : Date.parse(resetsAt));
const clockLimit = ({ name, resetsAt }: UsageLimit): ClockLimit => ({ name, resetsAt, session: name === SESSION });

/**
 * The limit that stops this account now; of several the one that resets last. Null: none does.
 * `named`: the one the CLI's message was about. A limit of one model only counts when it was that one.
 * `sure`: the message comes from the CLI's own hook, so that limit is used up whatever the percentage says.
 */
export function blockingLimit({ limits }: UsageReading, now: number, named: string | null = null, sure = false): ClockLimit | null {
  const blocking = limits.filter((limit) => {
    const meant = named !== null && isNamed(limit, named);
    return (meant || limit.name === SESSION || limit.name === WEEK) && ((meant && sure) || (limit.percent ?? 0) >= USED_UP) && resetAt(limit) > now;
  });
  return blocking.length === 0 ? null : clockLimit(blocking.reduce((last, limit) => (resetAt(limit) > resetAt(last) ? limit : last)));
}

/** The limit whose reset is offered as a time for a message: the one that stops the account, else the session's. Null when no reset is known. */
export function nextReset(reading: UsageReading | null, now: number): ClockLimit | null {
  const session = reading?.limits.find((limit) => limit.name === SESSION);
  const limit = reading && (blockingLimit(reading, now) ?? (session ? clockLimit(session) : null));
  return limit && limit.resetsAt !== null && Date.parse(limit.resetsAt) > now ? limit : null;
}
