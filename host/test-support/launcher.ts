// Stand-in for the TDZ server in the "host survives its launcher" test: launches a session, prints
// the host's state as one line of JSON, then idles until it is killed.
//
//   node launcher.ts <sessionDir> <meta as JSON>

import { launchHost } from "../src/client.ts";
import type { HostMeta } from "../src/protocol.ts";

const [sessionDir, metaJson] = process.argv.slice(2);
if (!sessionDir || !metaJson) throw new Error("usage: launcher.ts <sessionDir> <meta as JSON>");
const state = await launchHost(sessionDir, JSON.parse(metaJson) as HostMeta);
process.stdout.write(JSON.stringify(state) + "\n");
setInterval(() => {}, 60_000);
