import type { ReactNode } from 'react';
import { PageHead } from './PageHead.tsx';
import { Panel } from './Panel.tsx';
import { Sprite } from './Sprite.tsx';
import './ModuleOffline.css';

export type ModuleOfflineProps = {
  /** page title, e.g. "Sessions" */
  title: string;
  jp: string;
  /** catalogue number, e.g. "TDZ-03" */
  no: string;
  /** which phase of the plan builds this module */
  phase: string;
  /** one or two sentences on what the module will do */
  children: ReactNode;
  /** what is planned, as short bullet points */
  planned: string[];
};

/** Placeholder page for a module that is not built yet. */
export function ModuleOffline({ title, jp, no, phase, children, planned }: ModuleOfflineProps) {
  return (
    <>
      <PageHead title={title} jp={jp} no={no} />

      <Panel accent="amber" title="Module offline" jp="モジュール停止中" actions={<span className="tag tag--amber">{phase}</span>}>
        <div className="hazard hazard--amber" aria-hidden="true" />
        <div className="offline">
          <div className="offline__sprite">
            <Sprite state="idle" scale={4} />
            <span className="offline__zzz mono" aria-hidden="true">
              standby
            </span>
          </div>
          <div className="offline__body">
            <p className="offline__lead">{children}</p>
            <ul className="offline__list mono">
              {planned.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        </div>
        <div className="hazard hazard--amber" aria-hidden="true" />
      </Panel>
    </>
  );
}
