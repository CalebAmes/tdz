import { CLOCK_MESSAGE } from '../../../shared/api.ts';
import { useFx } from '../hooks/useFx.tsx';
import { useServerLink } from '../hooks/useServerLink.ts';
import { useQuiet, useWords } from '../hooks/useTheme.ts';
import { useWeather } from '../hooks/useWeather.ts';
import { useZenOffered } from '../hooks/useZen.ts';
import { AccountsList } from '../components/accounts/AccountsList.tsx';
import { Choice } from '../components/Choice.tsx';
import { PageHead } from '../components/PageHead.tsx';
import { Panel } from '../components/Panel.tsx';
import { ProfilesEditor } from '../components/ProfilesEditor.tsx';
import { ServerSwitch } from '../components/ServerSwitch.tsx';
import { SignalsPanel } from '../components/signals/SignalsPanel.tsx';
import { StyleGuide } from '../components/styleguide/StyleGuide.tsx';
import { RecentRepos } from '../components/git/RecentRepos.tsx';
import { TmuxSettings } from '../components/tmux/TmuxSettings.tsx';
import { ThemeSetting } from '../components/ThemeSetting.tsx';
import { Toggle } from '../components/Toggle.tsx';
import { UsageSettings } from '../components/usage/UsageSettings.tsx';
import { ZenThemeSetting } from '../components/zen/ZenThemes.tsx';
import type { WeatherChoice } from '../components/city/weather.ts';
import './System.css';

/** The server-side switch for the stand-in agents. */
function FakeAgentsToggle() {
  return (
    <div className="accent-amber">
      <ServerSwitch
        label="Fake agents"
        hint="New sessions start TDZ's offline stand-ins instead of the real claude, codex and opencode. For trying things out."
        read={(s) => s.fakeAgents}
        write={(fakeAgents) => ({ fakeAgents })}
      />
    </div>
  );
}

const WEATHER_CHOICES: { choice: WeatherChoice; label: string }[] = [
  { choice: 'auto', label: 'As it comes' },
  { choice: 'clear', label: 'Clear' },
  { choice: 'rain', label: 'Rain' },
];

/** The weather over the city: left to the night (it rains on some), or fixed by the person on this device. */
function WeatherSetting() {
  const { weather, choice, choose } = useWeather();
  return (
    <Choice
      label="City weather"
      hint={choice === 'auto' ? 'It rains on about one night in four. Tonight: ' + (weather === 'rain' ? 'rain.' : 'clear.') : 'Fixed on this device. In calm mode the rain stands still.'}
      choices={WEATHER_CHOICES}
      chosen={choice}
      onChoose={choose}
    />
  );
}

function Settings() {
  const { calm, setCalm } = useFx();
  const link = useServerLink();
  const zenOffered = useZenOffered();
  const quiet = useQuiet();
  return (
    <Panel title="Settings" jp="設定" accent="red">
      <ThemeSetting />
      {!quiet && (
        <>
          <div className="accent-red">
            <Toggle
              checked={calm}
              onChange={setCalm}
              label="Calm mode"
              hint="Holds the city still and turns off the wipes, misprints, entrances and the intro. Easier on the eyes and the battery. State lights and the characters keep moving: they tell you something."
            />
          </div>
          <WeatherSetting />
        </>
      )}
      {zenOffered && <ZenThemeSetting />}
      <FakeAgentsToggle />
      <p className="sys__note mono">
        server: {link.status === 'online' ? link.health.hostname + ' · tdz v' + link.health.version : link.status === 'offline' ? 'no signal' : 'linking…'}
      </p>
    </Panel>
  );
}

export function System() {
  const words = useWords();
  return (
    <>
      <PageHead title="System" jp="システム" no="TDZ-05" />
      <Settings />
      <SignalsPanel />
      <Panel title="tmux" jp="ティーマックス" accent="steel">
        <TmuxSettings />
      </Panel>
      <Panel title="Accounts" jp="アカウント" accent="steel">
        <p className="sys__lead dim">Use more than one Claude Code account: sign in to each once, see what each has left under Usage, and pick one when you start a session.</p>
        <AccountsList />
      </Panel>
      <Panel title="Usage" jp="使用量" accent="steel">
        <p className="sys__lead dim">
          Every 10 minutes while a page is open, TDZ asks each CLI that is shown how much of its limits is used. It runs claude -p "/usage" or codex app-server for a few seconds, which uses no tokens. The CLI asks with its own login; TDZ never sees it.
        </p>
        <UsageSettings />
      </Panel>
      <Panel title="After a limit" jp="再開" accent="steel">
        <div className="accent-steel">
          <ServerSwitch
            label="Continue by itself"
            hint={`When Claude Code stops on its session limit, TDZ sends "${CLOCK_MESSAGE}" about a minute after the reset. Claude Code often waits and continues by itself; then TDZ only steps in if it did not. Nothing is sent into a question, and never for a weekly limit.`}
            read={(s) => s.autoContinue}
            write={(autoContinue) => ({ autoContinue })}
          />
        </div>
      </Panel>
      <Panel title="Worktrees" jp="ワークツリー" accent="steel">
        <RecentRepos />
      </Panel>
      <Panel title="Profiles" jp="プロファイル" accent="steel">
        <p className="sys__lead dim">{`What ${words('NEW SESSION')} can launch. Builtin ones can be edited but not deleted.`}</p>
        <ProfilesEditor />
      </Panel>
      <section>
        <StyleGuide />
      </section>
    </>
  );
}
