// Everything under /api apart from /api/health. See shared/api.ts for the list.
import { Router } from "express";
import type { ErrorRequestHandler } from "express";
import type { Accounts } from "../accounts/index.ts";
import type { Context } from "../context/index.ts";
import type { LocationStore } from "../db/locations.ts";
import type { ProfileStore } from "../db/profiles.ts";
import type { SettingsStore } from "../db/settings.ts";
import { ApiFailure } from "../errors.ts";
import type { GitService } from "../git/index.ts";
import type { SessionManager } from "../sessions/manager.ts";
import type { TmuxService } from "../tmux/index.ts";
import type { Kb } from "../kb/index.ts";
import type { Push } from "../push/index.ts";
import type { Clock } from "../clock/index.ts";
import type { AttentionService } from "../signals/attention.ts";
import type { UsageService } from "../usage/index.ts";
import { accountsRouter } from "./accounts.ts";
import { agentRootsRouter, agentsRouter, contextSettingsRouter, filesRouter, skillsRouter } from "./context.ts";
import { kbRouter } from "./kb.ts";
import { legacyZoneRouter } from "./legacy-zone.ts";
import { gitRouter } from "./git.ts";
import { fsRouter, locationsRouter, settingsRouter } from "./misc.ts";
import { profilesRouter } from "./profiles.ts";
import { pushRouter } from "./push.ts";
import { sessionsRouter } from "./sessions.ts";
import { tmuxRouter } from "./tmux.ts";
import { signalRouter } from "./signals.ts";
import { usageRouter } from "./usage.ts";

export type Services = {
  manager: SessionManager;
  profiles: ProfileStore;
  locations: LocationStore;
  settings: SettingsStore;
  accounts: Accounts;
  context: Context;
  kb: Kb;
  attention: AttentionService;
  clock: Clock;
  push: Push;
  git: GitService;
  tmux: TmuxService;
  usage: UsageService;
  /** What "~" means on this server. */
  home: string;
  /** The retired zone folder and the home directory its links went into (see legacy-zone.ts). */
  legacyZone: { zoneDir: string; home: string };
  log: (message: string) => void;
};

export function apiRouter(services: Services): Router {
  const router = Router();
  const { context } = services;
  router.use("/sessions", sessionsRouter(services.manager, services.clock));
  router.use("/profiles", profilesRouter(services.profiles, services.manager));
  router.use("/locations", locationsRouter(services.locations));
  router.use("/fs", fsRouter());
  router.use("/settings", settingsRouter(services.settings, services.tmux));
  router.use("/context", contextSettingsRouter(context));
  router.use("/agent-roots", agentRootsRouter(context));
  router.use("/agents", agentsRouter(context, services.manager));
  router.use("/files", filesRouter(context));
  router.use("/skills", skillsRouter(context));
  router.use("/kb", kbRouter(services.kb));
  router.use("/git", gitRouter(services.git));
  router.use("/tmux", tmuxRouter(services.tmux, services.manager, services.home));
  router.use("/signal", signalRouter(services.attention));
  router.use("/push", pushRouter(services.push));
  router.use("/accounts", accountsRouter(services.accounts, services.manager, services.home));
  router.use("/usage", usageRouter(services.usage));
  router.use("/legacy-zone", legacyZoneRouter(services.legacyZone.zoneDir, services.legacyZone.home, context.discovery.invalidate));
  return router;
}

/** Turns whatever a handler threw into an ApiError body. Details of unexpected failures go to the log, not to the client. */
export function apiErrorHandler(log: (message: string) => void): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiFailure) {
      res.status(err.status).json(err.body());
      return;
    }
    // body-parser failures (malformed JSON, too large) carry their own 4xx status
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      res.status(status).json({ error: "bad request", reason: status === 413 ? "request body too large" : "malformed request body" });
      return;
    }
    log(`${req.method} ${req.originalUrl} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    res.status(500).json({ error: "internal error" });
  };
}
