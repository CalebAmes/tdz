// POST /api/signal — where bin/tdz-signal (a CLI's hook, or an agent by hand) says "this session needs the person".
import { Router } from "express";
import type { AttentionService } from "../signals/attention.ts";

export function signalRouter(attention: AttentionService): Router {
  const router = Router();
  router.post("/", (req, res) => {
    attention.signal(req.body);
    res.status(204).end();
  });
  return router;
}
