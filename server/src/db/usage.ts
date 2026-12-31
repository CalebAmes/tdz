// The last usage reading of each account, kept across restarts. See "Usage" in shared/api.ts.
import type { UsageReading } from "../../../shared/api.ts";
import type { Db } from "./database.ts";

export type UsageStore = ReturnType<typeof createUsageStore>;

export function createUsageStore(db: Db) {
  return {
    /** Null when there is none, or when what is stored is no longer readable. */
    get(account: string): UsageReading | null {
      const row = db.prepare("SELECT reading FROM usage_readings WHERE account = ?").get(account) as { reading: string } | undefined;
      if (!row) return null;
      try {
        const reading = JSON.parse(row.reading) as UsageReading;
        return Array.isArray(reading?.limits) && !Number.isNaN(Date.parse(reading.at)) ? reading : null;
      } catch {
        return null;
      }
    },
    save(account: string, reading: UsageReading): void {
      db.prepare("INSERT INTO usage_readings (account, reading) VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET reading = excluded.reading").run(account, JSON.stringify(reading));
    },
    remove(account: string): void {
      db.prepare("DELETE FROM usage_readings WHERE account = ?").run(account);
    },
  };
}
