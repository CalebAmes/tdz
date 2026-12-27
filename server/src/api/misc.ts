// The small endpoints: remembered locations, folder completion, settings.
import { Router } from "express";
import type { LocationStore } from "../db/locations.ts";
import type { SettingsStore } from "../db/settings.ts";
import { badInput } from "../errors.ts";
import { listDirs } from "../fsdirs.ts";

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

export function settingsRouter(settings: SettingsStore): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(settings.get());
  });
  router.patch("/", (req, res) => {
    res.json(settings.update(req.body));
  });
  return router;
}
