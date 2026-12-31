// /api/tmux — see "tmux" in shared/api.ts.
import { Router } from "express";
import { PANE_HISTORY_MAX } from "../../../shared/api.ts";
import type { Session, TmuxLayout, TmuxSession } from "../../../shared/api.ts";
import { isDir } from "../disk.ts";
import { ApiFailure, badInput, notFound, wrongState } from "../errors.ts";
import type { SessionManager } from "../sessions/manager.ts";
import { TMUX_NAME_PREFIX } from "../tmux/launch.ts";
import { TmuxFailure } from "../tmux/index.ts";
import type { TmuxService } from "../tmux/index.ts";
import type { ListedSession } from "../tmux/list.ts";

const isLive = (session: Session) => session.status === "starting" || session.status === "running";

export function tmuxRouter(tmux: TmuxService, manager: SessionManager, home: string): Router {
  const router = Router();

  /** tmux's own refusals and timeouts reach the person as what they are. */
  const asked = <T>(work: Promise<T>): Promise<T> =>
    work.catch((err: unknown) => {
      throw err instanceof TmuxFailure ? new ApiFailure(500, "tmux failed", err.message) : err;
    });

  /**
   * Which TDZ session is on a tmux session right now: the one TDZ started there — known by tmux's
   * id for it, so also after somebody renamed it — or the one whose terminal is attached to that name.
   */
  function mine(): (listed: ListedSession) => Session | null {
    const byId = manager.tmuxIds();
    const byName = new Map<string, Session>();
    for (const session of manager.list()) {
      if (session.tmux && isLive(session)) byName.set(session.tmux.name, session);
    }
    return (listed) => manager.find(byId.get(listed.id) ?? "") ?? byName.get(listed.name) ?? null;
  }

  /** The session a request names — looked up now, by its exact name, among the sessions tmux has. */
  async function named(body: unknown): Promise<ListedSession> {
    const name = body && typeof body === "object" ? (body as Record<string, unknown>).name : undefined;
    if (typeof name !== "string" || name === "") throw badInput("the name of a tmux session is required");
    const status = await tmux.status();
    if (!status.available) throw wrongState(`tmux is not available: ${status.reason}`);
    const listed = (await asked(tmux.sessions(true))).find((session) => session.name === name);
    if (!listed) throw notFound("tmux session");
    return listed;
  }

  router.get("/", async (_req, res) => {
    const status = await tmux.status();
    let sessions: TmuxSession[] = [];
    if (status.available) {
      const all = await asked(tmux.sessions());
      // TDZ's own sessions learn from the list too: a new name after a rename, and that one it was only detached from is gone.
      await manager.noteTmuxList(all);
      const owner = mine();
      // (a session TDZ is only detached from is not "on" its tmux session — but it is still the one TDZ started there)
      const detached = manager.tmuxIds(true);
      sessions = all.map(({ id, ...listed }) => {
        const session = owner({ id, ...listed });
        const started = session?.tmux?.role === "launch" ? session : manager.find(detached.get(id) ?? "");
        // What runs in a session TDZ started is the session's own command: tmux only sees the small script around it ("sh").
        return { ...listed, command: started?.command || listed.command, sessionId: session?.id ?? null, byTdz: listed.name.startsWith(TMUX_NAME_PREFIX) || started !== null };
      });
    }
    res.json({ status, sessions });
  });

  router.get("/pane", async (req, res) => {
    const { session, lines = String(PANE_HISTORY_MAX) } = req.query;
    if (typeof session !== "string") throw badInput("the id of a session is required");
    if (typeof lines !== "string" || !/^\d{1,5}$/.test(lines) || Number(lines) > PANE_HISTORY_MAX) throw badInput(`lines must be a number from 0 to ${PANE_HISTORY_MAX}`);
    const client = manager.tmuxClient(session);
    const pane = client === null ? null : await asked(tmux.paneOf(client, Number(lines)));
    if (pane === null) throw wrongState("the session is not a running tmux client");
    res.json(pane);
  });

  router.get("/layout", async (req, res) => {
    const { session } = req.query;
    if (typeof session !== "string") throw badInput("the id of a session is required");
    const client = manager.tmuxClient(session);
    const panes = client === null ? null : await asked(tmux.layoutOf(client));
    if (panes === null) throw wrongState("the session is not a running tmux client");
    const answer: TmuxLayout = { panes };
    res.json(answer);
  });

  router.post("/attach", async (req, res) => {
    const listed = await named(req.body);
    const { cols, rows } = req.body as Record<string, unknown>;
    // (with tmux's id: the session TDZ started there is that session under any name — a renamed one gets no twin)
    const { session, created } = await asked(manager.attachTmux(listed.name, isDir(listed.cwd) ? listed.cwd : home, { cols, rows }, listed.id));
    res.status(created ? 201 : 200).json(session);
  });

  router.post("/kill", async (req, res) => {
    const listed = await named(req.body);
    const session = mine()(listed);
    // A session TDZ started there is stopped the way TDZ stops sessions (its record then says so); anything else is tmux's to end.
    if (session?.tmux?.role === "launch") await manager.stop(session.id, "polite");
    else if (!(await asked(tmux.kill(listed.name)))) throw notFound("tmux session");
    res.status(204).end();
  });

  return router;
}
