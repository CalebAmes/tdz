// The themes of the app (Settings.theme). Here is what the server, the web app and the icon script all need to
// know of one; its colors are in web/src/styles/themes.css, its icons are drawn by web/scripts/build-sprites.ts.
// How to add one: docs/design-direction.md.
//
// Imported by the server and the web app: no dependencies outside this folder, erasable TypeScript only.

export type ThemeId = "night-city" | "concrete" | "deep-sea" | "midnight" | "forest" | "slate" | "original";

export type Theme = {
  id: ThemeId;
  name: string;
  /** The quiet look (web/src/styles/quiet.css): no characters, print details or effects. Without it, the original one. */
  quiet: boolean;
  /** The night skyline at the top of the pages. */
  city: boolean;
  /** --bg-0: also the color of the browser's own bars, and of the installed app while it opens. */
  ground: string;
  /** The dot on the tab's icon while a session needs the person. */
  dot: string;
};

/** In the order they are offered. */
export const THEMES: readonly Theme[] = [
  { id: "night-city", name: "Night city", quiet: true, city: true, ground: "#0a0c10", dot: "#f2b04a" },
  { id: "concrete", name: "Concrete", quiet: true, city: false, ground: "#37393c", dot: "#f7bc57" },
  { id: "deep-sea", name: "Deep sea", quiet: true, city: false, ground: "#042533", dot: "#f0c279" },
  { id: "midnight", name: "Midnight", quiet: true, city: false, ground: "#181d43", dot: "#f0c279" },
  { id: "forest", name: "Forest", quiet: true, city: false, ground: "#0b291d", dot: "#f0c279" },
  { id: "slate", name: "Slate", quiet: true, city: false, ground: "#232b33", dot: "#f0c279" },
  { id: "original", name: "Original", quiet: false, city: true, ground: "#0c0a09", dot: "#ff4a3d" },
];

/** What a new installation starts with. (One from before there were themes stays with "original": step 13 in server/src/db/migrations.ts.) */
export const DEFAULT_THEME: ThemeId = "night-city";

export const isThemeId = (value: unknown): value is ThemeId => THEMES.some(({ id }) => id === value);
export const themeOf = (id: ThemeId): Theme => THEMES.find((theme) => theme.id === id)!;

/** Where a theme's icons are; the same file names in each. */
export const iconFolder = (id: ThemeId): string => (id === "original" ? "/icons/" : `/icons/${id}/`);
export const manifestPath = (id: ThemeId): string => `/manifest.webmanifest?theme=${id}`;
