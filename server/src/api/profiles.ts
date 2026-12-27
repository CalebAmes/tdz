import { Router } from "express";
import type { ProfileStore } from "../db/profiles.ts";
import type { SessionManager } from "../sessions/manager.ts";

export function profilesRouter(profiles: ProfileStore, manager: SessionManager): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(profiles.list());
  });
  router.post("/", (req, res) => {
    res.status(201).json(profiles.create(req.body));
  });
  router.patch("/:id", (req, res) => {
    res.json(profiles.update(req.params.id, req.body));
  });
  router.delete("/:id", (req, res) => {
    profiles.remove(req.params.id);
    manager.profileRemoved(req.params.id);
    res.status(204).end();
  });
  return router;
}
