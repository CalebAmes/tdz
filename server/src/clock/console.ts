// Reading and typing into what runs in a session: through its host's terminal, or, for one in tmux,
// straight into the one pane that is meant. (What a tmux client shows can be another pane by then, and
// keys sent through it go wherever the person last clicked.)
import { look } from "../../../host/src/client.ts";
import type { Look } from "../../../host/src/client.ts";
import type { SessionReach } from "../sessions/manager.ts";
import type { PaneRef, TmuxService } from "../tmux/index.ts";

export type Console = {
  /** Null when it cannot be read now, or when keys would not reach the program. */
  look(): Promise<Look | null>;
  paste(text: string): Promise<void>;
  enter(): Promise<void>;
};
export type PanePort = Pick<TmuxService, "paneRef" | "paneScreen" | "typeIntoPane">;

/** A host that does not answer in this time has another problem. */
const SNAPSHOT_WAIT_MS = 3000;

export function terminalConsole({ link }: SessionReach): Console {
  let bracketed = false;
  return {
    look: () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(null), SNAPSHOT_WAIT_MS);
        link.snapshot((snapshot) => {
          clearTimeout(timer);
          look(snapshot).then((seen) => {
            bracketed = seen.bracketedPaste;
            resolve(seen);
          }, reject);
        });
      }),
    paste: async (text) => link.input(bracketed ? `\x1b[200~${text}\x1b[201~` : text),
    enter: async () => link.input("\r"),
  };
}

export function paneConsole(tmux: PanePort, pane: PaneRef): Console {
  return {
    async look() {
      const screen = await tmux.paneScreen(pane);
      return screen && { ...(await look(screen)), cursorRow: screen.cursorRow };
    },
    paste: (text) => tmux.typeIntoPane(pane, text),
    enter: () => tmux.typeIntoPane(pane, null),
  };
}
