import { Router } from "express";
import type { Clock } from "../clock/index.ts";
import type { SessionManager } from "../sessions/manager.ts";

export function sessionsRouter(manager: SessionManager, clock: Clock): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(manager.list());
  });
  router.post("/", async (req, res) => {
    res.status(201).json(await manager.create(req.body));
  });
  router.get("/:id", (req, res) => {
    res.json(manager.get(req.params.id));
  });
  router.patch("/:id", (req, res) => {
    res.json(manager.rename(req.params.id, req.body));
  });
  router.post("/:id/move", (req, res) => {
    res.json(manager.move(req.params.id, req.body));
  });
  router.post("/:id/stop", async (req, res) => {
    res.json(await manager.stop(req.params.id, "polite"));
  });
  router.post("/:id/kill", async (req, res) => {
    res.json(await manager.stop(req.params.id, "now"));
  });
  router.post("/:id/restart", async (req, res) => {
    // 201: a new session like the old one. 200: the same session again — its tmux session was still there.
    const { session, created } = await manager.restart(req.params.id);
    res.status(created ? 201 : 200).json(session);
  });
  router.put("/:id/clock", async (req, res) => {
    res.json(await clock.set(req.params.id, req.body));
  });
  router.delete("/:id/clock", (req, res) => {
    res.json(clock.cancel(req.params.id));
  });
  router.patch("/:id/limit", (req, res) => {
    res.json(manager.chooseAtLimit(req.params.id, req.body));
  });
  router.get("/:id/switch", (req, res) => {
    res.json(manager.switchCheck(req.params.id));
  });
  router.post("/:id/switch", async (req, res) => {
    res.json(await manager.switchTo(req.params.id, req.body));
  });
  router.delete("/:id/switch", (req, res) => {
    res.json(manager.dismissSwitch(req.params.id));
  });
  router.post("/:id/switch/back", (req, res) => {
    res.json(manager.switchBack(req.params.id));
  });
  router.delete("/:id", (req, res) => {
    manager.remove(req.params.id);
    res.status(204).end();
  });
  return router;
}
