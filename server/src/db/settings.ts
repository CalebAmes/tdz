// Settings the person changes in the app. A setting that was never changed follows the server's configuration.
//
// One row per top-level key of Settings, stored as JSON. Each key has one entry in KEYS below: how
// a stored value is read back (anything that does not fit falls back to the default, so an older or
// hand-edited database cannot break the server) and how a value from a PATCH is checked and merged.
import type { CliName, Settings } from "../../../shared/api.ts";
import { badInput } from "../errors.ts";
import type { Db } from "./database.ts";

export type SettingsStore = ReturnType<typeof createSettingsStore>;

export type SettingsOptions = {
  /** Why tmux cannot be used right now, or null when it can. Turning the tmux setting on is refused with this reason. */
  tmuxProblem?: () => string | null;
};

/** What the settings are until the person changes them; `fakeAgents` comes from the server's configuration. */
export function defaultSettings(fakeAgents: boolean): Settings {
  return {
    fakeAgents,
    tmux: false,
    hooks: { claude: true, codex: true, opencode: true },
    notify: { needsInput: true, turnDone: false, exited: false },
    usage: { claude: true, codex: true },
  };
}

type Key<T> = {
  /** A stored value → the setting; `fallback` wherever it does not fit. */
  read(stored: unknown, fallback: T): T;
  /** A value from a request → the new setting (merged into `current` for the grouped ones). Throws a 400 on anything else. */
  parse(given: unknown, current: T, options: SettingsOptions): T;
};

function flag(name: string): Key<boolean> {
  return {
    read: (stored, fallback) => (typeof stored === "boolean" ? stored : fallback),
    parse(given) {
      if (typeof given !== "boolean") throw badInput(`${name} must be true or false`);
      return given;
    },
  };
}

/** A group of named on/off switches. A PATCH may name only some of them; the others keep their value. */
function flags<N extends string>(name: string, names: readonly N[]): Key<Record<N, boolean>> {
  const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
  const merged = (onto: Record<N, boolean>, from: Record<string, unknown>) => {
    const next = { ...onto };
    for (const key of names) {
      if (typeof from[key] === "boolean") next[key] = from[key];
    }
    return next;
  };
  return {
    read: (stored, fallback) => (isRecord(stored) ? merged(fallback, stored) : fallback),
    parse(given, current) {
      if (!isRecord(given)) throw badInput(`${name} must be an object of ${names.join(", ")}`);
      for (const [key, value] of Object.entries(given)) {
        if (!(names as readonly string[]).includes(key)) throw badInput(`${name}.${key} is not a setting (${names.join(", ")})`);
        if (typeof value !== "boolean") throw badInput(`${name}.${key} must be true or false`);
      }
      return merged(current, given);
    },
  };
}

const CLIS: readonly CliName[] = ["claude", "codex", "opencode"];

const KEYS: { [K in keyof Settings]: Key<Settings[K]> } = {
  fakeAgents: flag("fakeAgents"),
  tmux: {
    ...flag("tmux"),
    parse(given, _current, options) {
      const on = flag("tmux").parse(given, false, options);
      const problem = on ? (options.tmuxProblem?.() ?? null) : null;
      if (problem !== null) throw badInput(`tmux cannot be turned on: ${problem}`);
      return on;
    },
  },
  hooks: flags("hooks", CLIS),
  notify: flags("notify", ["needsInput", "turnDone", "exited"]),
  usage: flags("usage", ["claude", "codex"]),
};
const NAMES = Object.keys(KEYS) as (keyof Settings)[];

export function createSettingsStore(db: Db, defaults: Settings, options: SettingsOptions = {}) {
  const get = (): Settings => {
    const stored = new Map<string, unknown>();
    for (const row of db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[]) {
      try {
        stored.set(row.key, JSON.parse(row.value));
      } catch {
        // not JSON: as if it had never been set
      }
    }
    const settings = { ...defaults };
    const fill = <K extends keyof Settings>(name: K) => {
      settings[name] = KEYS[name].read(stored.get(name), defaults[name]);
    };
    NAMES.forEach(fill);
    return settings;
  };
  const listeners = new Set<() => void>();
  const save = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");

  return {
    get,
    /** Changes the settings named in `body`; all of them are checked before any is stored. */
    update(body: unknown): Settings {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const given = body as Record<string, unknown>;
      const current = get();
      const changes: [string, unknown][] = [];
      const check = <K extends keyof Settings>(name: K) => {
        if (given[name] !== undefined) changes.push([name, KEYS[name].parse(given[name], current[name], options)]);
      };
      NAMES.forEach(check);
      for (const [name, value] of changes) save.run(name, JSON.stringify(value));
      if (changes.length > 0) for (const listener of listeners) listener();
      return get();
    },
    /** Called after a change was stored. */
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
