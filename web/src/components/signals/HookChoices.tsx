import type { CliName } from '../../../../shared/api.ts';
import { ServerSwitch } from '../ServerSwitch.tsx';

/** What TDZ adds to the command line, per CLI that can be given hooks at launch. */
const HOOKED: { cli: Exclude<CliName, 'opencode'>; hint: string }[] = [
  { cli: 'claude', hint: 'Starts claude with --settings pointing at a small file in the session’s own data folder: its Notification and Stop hooks tell TDZ when it asks for something and when its turn is over.' },
  {
    cli: 'codex',
    hint: 'Starts codex with -c notify=[…]: it tells TDZ when a turn is over (its questions are read off the screen). A notify of your own in ~/.codex/config.toml is left alone; finished turns are then not reported.',
  },
];

/**
 * Settings.hooks: may TDZ pass its hook settings to a CLI when it launches one? Everything goes
 * on the command line of that one session; the CLIs' own configuration files are never edited.
 */
export function HookChoices() {
  return (
    <div className="sig__group accent-steel">
      {HOOKED.map(({ cli, hint }) => (
        <ServerSwitch
          key={cli}
          label={
            <>
              Hooks for <span className={'sig__cli agent-' + cli}>{cli}</span>
            </>
          }
          hint={hint}
          read={(s) => s.hooks[cli]}
          write={(on, s) => ({ hooks: { ...s.hooks, [cli]: on } })}
        />
      ))}
      {/* no switch: there is nothing to pass */}
      <div className="sig__fixed">
        <span className="sig__fixed-label">
          <span className="sig__cli agent-opencode">opencode</span> · screen watching only
        </span>
        <span className="sig__fixed-hint">It has no hook that can be given at launch. TDZ reads its questions off the screen, as it does for every session.</span>
      </div>
    </div>
  );
}
