// Development: run the API server (restarting on change) and the Vite dev server together.
// Open http://localhost:5173 — Vite proxies /api and /ws to the server on 3333.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const children: ChildProcess[] = [];

function run(label: string, cmd: string, args: string[]) {
  const child = spawn(cmd, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const tag = `[${label}] `;
  for (const stream of [child.stdout, child.stderr]) {
    let rest = "";
    stream?.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) console.log(tag + line);
    });
  }
  child.on("exit", (code) => {
    console.log(`${tag}exited (${code})`);
    stop(code ?? 1);
  });
  children.push(child);
}

let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

run("server", process.execPath, ["--watch", "server/src/main.ts"]);
run("web", npm, ["run", "dev", "-w", "web"]);
