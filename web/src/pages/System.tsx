import { useFx } from '../hooks/useFx.tsx';
import { useServerLink } from '../hooks/useServerLink.ts';
import { useWeather } from '../hooks/useWeather.ts';
import { Button } from '../components/Button.tsx';
import { PageHead } from '../components/PageHead.tsx';
import { Panel } from '../components/Panel.tsx';
import { ProfilesEditor } from '../components/ProfilesEditor.tsx';
import { ServerSwitch } from '../components/ServerSwitch.tsx';
import { SignalsPanel } from '../components/signals/SignalsPanel.tsx';
import { StyleGuide } from '../components/styleguide/StyleGuide.tsx';
import { RecentRepos } from '../components/git/RecentRepos.tsx';
import { TmuxSettings } from '../components/tmux/TmuxSettings.tsx';
import { Toggle } from '../components/Toggle.tsx';
import { UsageSettings } from '../components/usage/UsageSettings.tsx';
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
    <div className="sys__choice">
      <div className="sys__choice-text">
        <span className="sys__choice-label" id="weather-label">
          City weather
        </span>
        <span className="sys__choice-hint">
          {choice === 'auto' ? 'It rains on about one night in four. Tonight: ' + (weather === 'rain' ? 'rain.' : 'clear.') : 'Fixed on this device. In calm mode the rain stands still.'}
        </span>
      </div>
      <div className="sys__choice-buttons" role="group" aria-labelledby="weather-label">
        {WEATHER_CHOICES.map((c) => (
          <Button key={c.choice} size="sm" pressed={choice === c.choice} onClick={() => choose(c.choice)}>
            {c.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function Settings() {
  const { calm, setCalm } = useFx();
  const link = useServerLink();
  return (
    <Panel title="Settings" jp="設定" accent="red">
      <div className="accent-red">
        <Toggle
          checked={calm}
          onChange={setCalm}
          label="Calm mode"
          hint="Holds the city still and turns off the wipes, misprints, entrances and the intro. Easier on the eyes and the battery. State lights and the characters keep moving: they tell you something."
        />
      </div>
      <WeatherSetting />
      <FakeAgentsToggle />
      <p className="sys__note mono">
        server: {link.status === 'online' ? link.health.hostname + ' · tdz v' + link.health.version : link.status === 'offline' ? 'no signal' : 'linking…'}
      </p>
    </Panel>
  );
}

export function System() {
  return (
    <>
      <PageHead title="System" jp="システム" no="TDZ-05" />
      <Settings />
      <SignalsPanel />
      <Panel title="tmux" jp="ティーマックス" accent="steel">
        <TmuxSettings />
      </Panel>
      <Panel title="Usage" jp="使用量" accent="steel">
        <p className="sys__lead dim">
          While a page is open, TDZ asks each CLI every 10 minutes how much of its limits is used. The CLI does the asking with its own login; TDZ never sees it.
        </p>
        <UsageSettings />
      </Panel>
      <Panel title="Worktrees" jp="ワークツリー" accent="steel">
        <RecentRepos />
      </Panel>
      <Panel title="Profiles" jp="プロファイル" accent="steel">
        <p className="sys__lead dim">What NEW SESSION can launch. Builtin ones can be edited but not deleted.</p>
        <ProfilesEditor />
      </Panel>
      <section>
        <StyleGuide />
      </section>
    </>
  );
}
