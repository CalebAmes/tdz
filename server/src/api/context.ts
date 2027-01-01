// Agents in place: the settings, agent roots, agents, and the person's files and skills. See shared/api.ts.
import { Router } from "express";
import type { Context } from "../context/index.ts";
import { parseCommand } from "../db/profiles.ts";
import { badInput } from "../errors.ts";
import type { SessionManager } from "../sessions/manager.ts";

function once(value: unknown, name: string): string {
  if (typeof value !== "string") throw badInput(`${name} must be given once`);
  return value;
}

export function contextSettingsRouter(context: Context): Router {
  const router = Router();
  router.get("/settings", (_req, res) => {
    res.json(context.settings.get());
  });
  router.put("/settings", (req, res) => {
    res.json(context.settings.set(req.body));
  });
  return router;
}

export function agentRootsRouter(context: Context): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(context.roots.list());
  });
  router.post("/", (req, res) => {
    res.status(201).json(context.roots.add(req.body));
  });
  router.patch("/:id", (req, res) => {
    res.json(context.roots.relabel(req.params.id, req.body));
  });
  router.delete("/:id", (req, res) => {
    context.roots.remove(req.params.id);
    res.status(204).end();
  });
  return router;
}

export function agentsRouter(context: Context, manager: SessionManager): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(context.agents.list());
  });
  router.get("/detail", async (req, res) => {
    res.json(await context.agents.detail(once(req.query.path, "path")));
  });
  router.get("/mcp", (req, res) => {
    res.json(context.agents.mcp(once(req.query.path, "path")));
  });
  router.patch("/meta", (req, res) => {
    res.json(context.agents.patchMeta(req.body));
  });
  router.post("/", async (req, res) => {
    res.status(201).json(await context.agents.create(req.body));
  });
  router.post("/sessions", async (req, res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
    const { path, profileId, command, account, name, cols, rows, project, worktree } = body;
    if (typeof path !== "string") throw badInput("a path is required");
    const session = await manager.create({ agentPath: path, profileId, command, account, name, cols, rows, project, worktree });
    // What it was started with by hand is how it starts next time.
    if (session.agentPath !== null && (typeof profileId === "string" || typeof command === "string")) {
      context.agents.saveLaunch(session.agentPath, typeof profileId === "string" ? { profileId } : { command: parseCommand(command) });
    }
    if (session.agentPath !== null && typeof account === "string") context.agents.saveLaunch(session.agentPath, { account });
    // The project it was started on is offered again next time (the project itself, not the worktree made in it).
    if (session.agentPath !== null && typeof project === "string") context.agents.saveProject(session.agentPath, project);
    res.status(201).json(session);
  });
  return router;
}

export function filesRouter(context: Context): Router {
  const router = Router();
  router.get("/", (req, res) => {
    res.json(context.files.read(once(req.query.path, "path")));
  });
  router.put("/", (req, res) => {
    res.json(context.files.write(req.body));
  });
  router.delete("/", (req, res) => {
    context.files.remove(once(req.query.path, "path"));
    res.status(204).end();
  });
  router.post("/link", (req, res) => {
    res.status(201).json(context.files.link(req.body));
  });
  return router;
}

export function skillsRouter(context: Context): Router {
  const router = Router();
  router.post("/", (req, res) => {
    res.status(201).json(context.skills.create(req.body));
  });
  router.delete("/", (req, res) => {
    context.skills.remove(once(req.query.dir, "dir"));
    res.status(204).end();
  });
  router.post("/copy", (req, res) => {
    res.status(201).json(context.skills.copy(req.body));
  });
  return router;
}
