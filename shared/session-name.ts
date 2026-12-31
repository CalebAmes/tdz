// What a session is called, wherever it is named. Two agents started in the same folder have the same
// made-up name; what the agent itself says it is working on (its terminal title) tells them apart. So:
//  - a name the person typed, and nothing else;
//  - without one, the title, with the made-up name ("claude · neon-market") as the small line that goes with it;
//  - without a title, the made-up name.
//
// Imported by the server and the web app: no dependencies, erasable TypeScript only.
import type { Session } from "./api.ts";

/** (An older server sends neither `title` nor `named`: then the name is all there is.) */
export type NamedSession = Pick<Session, "name"> & Partial<Pick<Session, "title" | "named">>;

const titled = (session: NamedSession) => !session.named && !!session.title;

/** The main line. */
export const sessionName = (session: NamedSession): string => (titled(session) ? session.title! : session.name);

/** The small line under or beside it: the made-up name when the main line is the title; null when the main line says it all. */
export const sessionByline = (session: NamedSession): string | null => (titled(session) ? session.name : null);

/** The folder to show with it: where a shell is now, else where the session was started. */
export const sessionFolder = (session: Pick<Session, "cwd"> & Partial<Pick<Session, "folder">>): string => session.folder ?? session.cwd;

/** Both in one line, for where there is only text (accessible labels, the browser tab): "Fix the login (claude · neon-market)". */
export function sessionLabel(session: NamedSession): string {
  const byline = sessionByline(session);
  return byline === null ? session.name : `${session.title} (${byline})`;
}
