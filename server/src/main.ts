import { loadConfig } from "./config.ts";
import { createGuard, localHostnames, tailscaleHostnames } from "./guard.ts";
import { startServer } from "./server.ts";

// One misbehaving session or socket must not take the server (and everyone's view) down with it.
process.on("uncaughtException", (err) => console.error("uncaught exception:", err));
process.on("unhandledRejection", (err) => console.error("unhandled rejection:", err));

// Before anything is created (the imports above create nothing): files and directories made by
// this process, and by the session hosts it starts, are for this account only — terminal logs,
// environments, the database. The umask the server was started with is remembered: it is the
// person's, and what they run in a session (and the worktrees made for them) gets it back.
const userUmask = process.umask(0o077);

const config = loadConfig();
const guard = createGuard([...localHostnames(), ...config.allowedHosts], { log: (message) => console.error(message) });

try {
  const server = await startServer(config, guard, { userUmask });
  console.log(`TDZ ${config.version} listening on http://${config.host}:${server.port}`);
  console.log(`  data: ${config.dataDir} — ${server.manager.list().filter((s) => s.status === "running").length} session(s) running`);
  // Asking Tailscale can take a moment and must not hold up the start. Until it answers, requests
  // addressed to the tailnet name are refused like any unknown name; the local names work at once.
  void tailscaleHostnames().then((names) => {
    guard.allow(names);
    console.log(`  reachable as: ${[...guard.allowed].sort().join(", ")}`);
  });

  // Shutting down closes the browser sockets and nothing else: sessions live in their own host
  // processes and are picked up again by the next start.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      setTimeout(() => process.exit(0), 2000).unref();
      void server.close().then(() => process.exit(0));
    });
  }
} catch (err) {
  const code = (err as NodeJS.ErrnoException).code;
  console.error(code === "EADDRINUSE" ? `Port ${config.port} is already in use — is TDZ already running?` : err);
  process.exit(1);
}
