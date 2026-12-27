// Runs after "npm install".
// node-pty 1.1 ships its macOS helper program without the executable bit, which makes every
// terminal start fail there with "posix_spawnp failed". Put the bit back. No-op on other systems.
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const prebuilds = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "node-pty", "prebuilds");
if (existsSync(prebuilds)) {
  for (const dir of readdirSync(prebuilds)) {
    const helper = join(prebuilds, dir, "spawn-helper");
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}
