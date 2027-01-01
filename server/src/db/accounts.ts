// The accounts of the CLIs. See "Accounts" in shared/api.ts.
import type { UsageCli } from "../../../shared/api.ts";
import { randomId } from "../ids.ts";
import { transaction } from "./database.ts";
import type { Db } from "./database.ts";

export type AccountRow = {
  id: string;
  cli: UsageCli;
  name: string;
  color: string | null;
  /** The folder TDZ made for it; null for the CLI's first account. */
  configDir: string | null;
  shared: boolean;
};

type Row = { id: string; cli: string; name: string; color: string | null; config_dir: string | null; shared: number };
const toAccount = (row: Row): AccountRow => ({ id: row.id, cli: row.cli as UsageCli, name: row.name, color: row.color, configDir: row.config_dir, shared: row.shared === 1 });

export type AccountStore = ReturnType<typeof createAccountStore>;

export function createAccountStore(db: Db) {
  return {
    /** Per CLI, the first one first. */
    all(): AccountRow[] {
      return (db.prepare("SELECT * FROM accounts ORDER BY cli, sort").all() as Row[]).map(toAccount);
    },
    insert(account: Omit<AccountRow, "id">): AccountRow {
      const id = randomId();
      const { sort } = db.prepare("SELECT COALESCE(MAX(sort), -1) + 1 AS sort FROM accounts WHERE cli = ?").get(account.cli) as { sort: number };
      db.prepare("INSERT INTO accounts (id, cli, name, color, sort, config_dir, shared, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, account.cli, account.name, account.color, sort, account.configDir, account.shared ? 1 : 0, new Date().toISOString());
      return { ...account, id };
    },
    rename(id: string, name: string): void {
      db.prepare("UPDATE accounts SET name = ? WHERE id = ?").run(name, id);
    },
    /** Profiles and agents that kept it keep none from now on. */
    remove(id: string): void {
      transaction(db, () => {
        db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
        db.prepare("DELETE FROM usage_readings WHERE account IN (?, ?)").run(id, `fake-${id}`);
      });
    },
  };
}
