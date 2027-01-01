// Which folder the new-session sheet starts from until the person chooses one.
import type { Profile } from '../../../shared/api.ts';

/** Where a shell opens: the home folder of the machine TDZ runs on, which the server puts in for "~". */
export const HOME = '~';

/** Whether a profile opens a shell rather than an agent. (An empty command is the login shell, whatever the profile is labeled.) */
export const opensShell = (profile: Pick<Profile, 'agent' | 'command'> | undefined): boolean => profile !== undefined && (profile.agent === 'shell' || profile.command === '');

/**
 * What stands in the folder box. `chosen`: what the person typed, picked or opened the sheet for; null while they have
 * not. `suggested`: the folder used last, which is a guess at where an agent is to work and says nothing about a shell.
 */
export const folderInBox = (chosen: string | null, shell: boolean, suggested: string): string => chosen ?? (shell ? HOME : suggested);
