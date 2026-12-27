// The real session hosts: detached processes reached through the host package's client library.
import { connectHost, defaultSocketPath, isAlive, launchHost, readFinalSnapshot, readState } from "../../../host/src/client.ts";
import type { HostApi } from "./host.ts";

/**
 * `userUmask`: the umask the sessions' commands run with — the one the server itself was started
 * with, before it made its own files private. Absent: whatever this process has now.
 */
export function hostProcesses(userUmask?: number): HostApi {
  return {
    launch: (sessionDir, meta) => launchHost(sessionDir, meta, { userUmask }),
    connect: (socketPath) => connectHost(socketPath),
    readState,
    readFinalSnapshot,
    isAlive,
    socketPath: defaultSocketPath,
  };
}
