// A host whose session directory path is too long for a unix socket listens under the system temp
// dir instead (see defaultSocketPath in the host package). The host removes that file when it ends;
// one that was killed cannot, so deleting the session clears it away.
import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";

const TEMP_SOCKET_NAME = /^tdz-[0-9a-f]{16}\.sock$/;

function realDir(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * Removes `socketPath` if — and only if — it is a socket file with a name of the kind TDZ gives
 * out, directly inside a temp directory. Anything else is left alone. Returns whether a file was removed.
 */
export function removeTempSocket(socketPath: string): boolean {
  if (!TEMP_SOCKET_NAME.test(basename(socketPath))) return false;
  const dir = realDir(dirname(socketPath));
  if (dir === null || ![tmpdir(), "/tmp"].map(realDir).includes(dir)) return false;
  try {
    if (!lstatSync(socketPath).isSocket()) return false;
    unlinkSync(socketPath);
    return true;
  } catch {
    return false; // already gone
  }
}
