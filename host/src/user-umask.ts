// The umask a session's command runs with.
//
// The server keeps its own files private by running with umask 077, and a host inherits that — but
// the command in the session is the person's own program: what an agent creates in their projects
// must get the modes their own shell would give it (0644 / 0755 with the usual umask 022), not
// 0600 / 0700. So the server remembers the umask it was started with and hands it to the host in
// the host's environment (not the command's), and the host switches to it for the moment it
// starts the command. Everything the host itself writes has an explicit private mode either way.

export const USER_UMASK_ENV = "TDZ_USER_UMASK";

/** The host's environment: the launcher's own, with the umask for the command set — or cleared, so a stale value never applies. */
export function hostEnv(base: NodeJS.ProcessEnv, userUmask: number | undefined): NodeJS.ProcessEnv {
  const env = { ...base };
  if (userUmask === undefined) delete env[USER_UMASK_ENV];
  else env[USER_UMASK_ENV] = (userUmask & 0o777).toString(8).padStart(3, "0");
  return env;
}

/** The umask named in the host's environment (octal, as the shell's "umask" prints it); null when there is none or it is not one. */
export function userUmask(env: NodeJS.ProcessEnv): number | null {
  const text = env[USER_UMASK_ENV];
  return text !== undefined && /^[0-7]{1,4}$/.test(text) ? Number.parseInt(text, 8) & 0o777 : null;
}
