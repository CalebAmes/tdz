// The small endpoints: remembered locations, folder completion, settings.
import { Router } from "express";
import type { LocationStore } from "../db/locations.ts";
import type { SettingsStore } from "../db/settings.ts";
import { badInput } from "../errors.ts";
import { listDirs } from "../fsdirs.ts";
import type { TmuxService } from "../tmux/index.ts";

export function locationsRouter(locations: LocationStore): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(locations.list());
  });
  router.delete("/:id", (req, res) => {
    locations.remove(req.params.id);
    res.status(204).end();
  });
  return router;
}

export function fsRouter(): Router {
  const router = Router();
  router.get("/dirs", (req, res) => {
    const path = req.query.path ?? "";
    if (typeof path !== "string") throw badInput("path must be given once");
    res.json(listDirs(path));
  });
  return router;
}

/** (Both wait for the look for tmux at startup: before it, whether sessions start in tmux is not known.) */
export function settingsRouter(settings: SettingsStore, tmux: Pick<TmuxService, "looked">): Router {
  const router = Router();
  router.get("/", async (_req, res) => {
    await tmux.looked;
    res.json(settings.shown());
  });
  router.patch("/", async (req, res) => {
    await tmux.looked;
    settings.update(req.body);
    res.json(settings.shown());
  });
  return router;
}
