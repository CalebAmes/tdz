// The retired zone: what is left of its links, and putting everything back. Goes when legacy-zone.ts goes.
import { Router } from "express";
import { badInput } from "../errors.ts";
import { inspectLegacyZone, restoreLegacyZone } from "../legacy-zone.ts";

export function legacyZoneRouter(zoneDir: string, home: string, changed: () => void): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(inspectLegacyZone(zoneDir, home));
  });
  router.post("/restore", (req, res) => {
    // Optional: links to remove even though nothing can be put back in their place (only links the inspection lists are ever touched).
    const removeAnyway: unknown = (req.body as { removeAnyway?: unknown } | undefined)?.removeAnyway ?? [];
    if (!Array.isArray(removeAnyway) || !removeAnyway.every((path) => typeof path === "string")) throw badInput("removeAnyway must be a list of paths");
    const report = restoreLegacyZone(zoneDir, home, new Set(removeAnyway as string[]));
    changed(); // files came back into ~/.claude and project folders
    res.json(report);
  });
  return router;
}
