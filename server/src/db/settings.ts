// Settings the person changes in the app. A setting that was never changed follows the server's configuration.
//
// One row per top-level key of Settings, stored as JSON. Each key has one entry in KEYS below: how
// a stored value is read back (anything that does not fit falls back to the default, so an older or
// hand-edited database cannot break the server) and how a value from a PATCH is checked and merged.
import type { CliName, Settings, UsageChoice } from "../../../shared/api.ts";
import { DEFAULT_THEME, THEMES, isThemeId } from "../../../shared/themes.ts";
import { badInput } from "../errors.ts";
import type { Db } from "./database.ts";

export type SettingsStore = ReturnType<typeof createSettingsStore>;

export type SettingsOptions = {
  /** Why tmux cannot be used right now, or null when it can. Turning the tmux setting on is refused with this reason. */
  tmuxProblem?: () => string | null;
};

/** What the settings are until the person changes them; `fakeAgents` comes from the server's configuration. `tmux` is a wish here: see `shown`. */
export function defaultSettings(fakeAgents: boolean): Settings {
  return {
    theme: DEFAULT_THEME,
    fakeAgents,
    tmux: true,
    hooks: { claude: true, codex: true, opencode: true },
    notify: { needsInput: true, turnDone: false, exited: false },
    usage: { claude: "auto", codex: "auto" },
    autoContinue: false,
    autoSwitch: false,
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

type Kind<V> = { fits(value: unknown): value is V; words: string };
const ON_OFF: Kind<boolean> = { fits: (value) => typeof value === "boolean", words: "true or false" };
const USAGE_CHOICE: Kind<UsageChoice> = { fits: (value) => value === "auto" || value === "always" || value === "never", words: "auto, always or never" };

/**
 * A group of named settings of one kind. A PATCH may name only some of them; the others keep their value.
 * `today`: what a stored value of an older version means now.
 */
function group<N extends string, V>(name: string, names: readonly N[], kind: Kind<V>, today: (stored: unknown) => unknown = (stored) => stored): Key<Record<N, V>> {
  const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
  const merged = (onto: Record<N, V>, from: Record<string, unknown>) => {
    const next = { ...onto };
    for (const key of names) {
      const value = from[key];
      if (kind.fits(value)) next[key] = value;
    }
    return next;
  };
  return {
    read: (stored, fallback) => (isRecord(stored) ? merged(fallback, Object.fromEntries(Object.entries(stored).map(([key, value]) => [key, today(value)]))) : fallback),
    parse(given, current) {
      if (!isRecord(given)) throw badInput(`${name} must be an object of ${names.join(", ")}`);
      for (const [key, value] of Object.entries(given)) {
        if (!(names as readonly string[]).includes(key)) throw badInput(`${name}.${key} is not a setting (${names.join(", ")})`);
        if (!kind.fits(value)) throw badInput(`${name}.${key} must be ${kind.words}`);
      }
      return merged(current, given);
    },
  };
}

const CLIS: readonly CliName[] = ["claude", "codex", "opencode"];

const KEYS: { [K in keyof Settings]: Key<Settings[K]> } = {
  theme: {
    read: (stored, fallback) => (isThemeId(stored) ? stored : fallback),
    parse(given) {
      if (!isThemeId(given)) throw badInput(`theme must be one of ${THEMES.map(({ id }) => id).join(", ")}`);
      return given;
    },
  },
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
  hooks: group("hooks", CLIS, ON_OFF),
  notify: group("notify", ["needsInput", "turnDone", "exited"], ON_OFF),
  // (It was a switch. Off was chosen by hand; on was the default, and stored along when the other one was changed.)
  usage: group("usage", ["claude", "codex"], USAGE_CHOICE, (stored) => (stored === false ? "never" : stored === true ? "auto" : stored)),
  autoContinue: flag("autoContinue"),
  autoSwitch: flag("autoSwitch"),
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
    /** The settings as the app is told them: tmux is on only when new sessions really start in it. */
    shown(): Settings {
      const settings = get();
      return { ...settings, tmux: settings.tmux && (options.tmuxProblem?.() ?? null) === null };
    },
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
