// The accounts of the CLIs. See "Accounts" in shared/api.ts.
import { Router } from "express";
import type { Accounts } from "../accounts/index.ts";
import type { SessionManager } from "../sessions/manager.ts";

export function accountsRouter(accounts: Accounts, manager: SessionManager, home: string): Router {
  const router = Router();
  router.get("/", (_req, res) => {
    res.json(accounts.list());
  });
  router.get("/plan", (req, res) => {
    res.json(accounts.plan(req.query.name));
  });
  router.post("/", (req, res) => {
    res.status(201).json(accounts.add(req.body));
  });
  router.patch("/:id", (req, res) => {
    res.json(accounts.rename(req.params.id, req.body));
  });
  router.delete("/:id", (req, res) => {
    accounts.remove(req.params.id, manager.inAccount(req.params.id).length);
    res.status(204).end();
  });
  router.post("/:id/sign-in", async (req, res) => {
    const { account, command } = accounts.signInCommand(req.params.id);
    const running = manager.inAccount(account.id).find((session) => session.signIn);
    res.status(201).json(running ?? (await manager.create({ command, account: account.id, cwd: home, name: `Sign in · ${account.name}`, cols: req.body?.cols, rows: req.body?.rows })));
  });
  return router;
}
