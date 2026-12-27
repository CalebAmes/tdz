// Web Push: the devices that want to be told, and a test message. See "Signals" in shared/api.ts.
import { Router } from "express";
import type { Push } from "../push/index.ts";

export function pushRouter(push: Push): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(push.info());
  });
  router.post("/subscriptions", async (req, res) => {
    res.status(201).json(await push.subscribe(req.body, req.get("user-agent")));
  });
  router.delete("/subscriptions/:id", (req, res) => {
    push.remove(req.params.id);
    res.status(204).end();
  });
  router.post("/test", async (req, res) => {
    await push.test(req.body);
    res.status(204).end();
  });
  return router;
}
