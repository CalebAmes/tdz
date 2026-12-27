// The data directory holds terminal output, environment variables and the database: private to the
// account TDZ runs as. (main.ts also sets the process umask, so everything created later — by the
// server or by the session hosts it starts — is private from the first moment.)
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const DATABASE_FILE = "tdz.db";

/** Makes the directory (0700) and the database files in it (0600) private. Run before and after opening the database. */
export function makePrivate(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  chmodSync(dataDir, 0o700);
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = join(dataDir, DATABASE_FILE + suffix);
    if (existsSync(file)) chmodSync(file, 0o600);
  }
}
