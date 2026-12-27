// Which rows of a tmux client's screen are tmux's own: the status line (none, one, or up to five
// rows, at the top or the bottom) and a pane's title border. The session host leaves them out of
// what it reports about the command (HostMeta.chrome) — the clock in a status line is not an agent at work.

export type Chrome = { top: number; bottom: number };

/** What tmux shows when nobody has configured anything, and the assumption when tmux cannot say. */
export const DEFAULT_CHROME: Chrome = { top: 0, bottom: 1 };

/**
 * From the values of tmux's options: `status` ("on", "off", or "2"–"5" rows), `status-position`
 * ("top" / "bottom"), and — when known — `pane-border-status` ("off", "top", "bottom").
 */
export function chromeOf(status: string, position: string, paneBorder = "off"): Chrome {
  const rows = status === "off" ? 0 : /^[2-5]$/.test(status) ? Number(status) : 1;
  const chrome = position === "top" ? { top: rows, bottom: 0 } : { top: 0, bottom: rows };
  if (paneBorder === "top") chrome.top += 1;
  if (paneBorder === "bottom") chrome.bottom += 1;
  return chrome;
}

/** Reads "status on" / "status-position top" out of what "tmux show-options" prints; null when `status` is not among it. */
export function chromeFromOptions(text: string): Chrome | null {
  const value = (name: string) => new RegExp(`^${name} (\\S+)`, "m").exec(text)?.[1];
  const status = value("status");
  return status === undefined ? null : chromeOf(status, value("status-position") ?? "bottom");
}
