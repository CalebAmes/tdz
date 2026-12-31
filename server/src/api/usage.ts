// How much of its limits each account has used. See "Usage" in shared/api.ts.
import { Router } from "express";
import { badInput } from "../errors.ts";
import type { UsageService } from "../usage/index.ts";

export function usageRouter(usage: UsageService): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(usage.get());
  });
  router.post("/read", (req, res) => {
    const refresh: unknown = req.body?.refresh ?? false;
    if (typeof refresh !== "boolean") throw badInput("refresh must be true or false");
    usage.ask(refresh);
    res.json(usage.get());
  });
  return router;
}
