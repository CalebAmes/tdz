import type { ReactNode } from 'react';
import type { Profile } from '../../../../shared/api.ts';
import { characterOf } from '../characters.ts';
import { Sprite } from '../Sprite.tsx';
import './NewSession.css';

export type ProfileTilesProps = {
  profiles: Profile[];
  selectedId: string | null;
  onSelect: (profile: Profile) => void;
  /** Names the group for assistive technology. */
  label?: string;
  /** Further tiles after the profiles (the agents' "a command of its own"). */
  children?: ReactNode;
};

/** The launch profiles as a grid of tiles, one of them chosen: the new-session sheet's step 1, and "how to start this agent". */
export function ProfileTiles({ profiles, selectedId, onSelect, label = 'Profile', children }: ProfileTilesProps) {
  return (
    <div className="profiles" role="radiogroup" aria-label={label}>
      {profiles.map((p) => (
        <button key={p.id} type="button" role="radio" aria-checked={p.id === selectedId} className={'profile agent-' + p.agent + (p.id === selectedId ? ' is-selected' : '')} onClick={() => onSelect(p)}>
          <span className="profile__name">{p.name}</span>
          <span className="profile__cmd mono">{p.command === '' ? 'login shell' : '$ ' + p.command}</span>
          {/* the chosen one's character steps into the tile: who will be running */}
          {p.id === selectedId && <Sprite character={characterOf(p.agent)} state="starting" scale={1} className="profile__who" />}
        </button>
      ))}
      {children}
    </div>
  );
}
