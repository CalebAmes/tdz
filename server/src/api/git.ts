// /api/git — see "Worktrees" in shared/api.ts.
import { Router } from "express";
import { badInput } from "../errors.ts";
import type { GitService } from "../git/index.ts";

function once(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") throw badInput(`${name} is required (once)`);
  return value;
}

export function gitRouter(git: GitService): Router {
  const router = Router();
  router.get("/info", async (req, res) => {
    res.json(await git.info(once(req.query.dir, "dir")));
  });
  router.get("/worktrees", async (req, res) => {
    res.json(await git.worktrees(once(req.query.dir, "dir")));
  });
  router.get("/branches", async (req, res) => {
    res.json(await git.branches(once(req.query.dir, "dir")));
  });
  router.post("/worktrees", async (req, res) => {
    const body: unknown = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
    const { dir, branch, base } = body as Record<string, unknown>;
    res.status(201).json(await git.create(dir, branch, base));
  });
  router.delete("/worktrees", async (req, res) => {
    const force = req.query.force;
    if (force !== undefined && force !== "0" && force !== "1") throw badInput("force must be 0 or 1");
    await git.remove(once(req.query.path, "path"), force === "1");
    res.status(204).end();
  });
  return router;
}
