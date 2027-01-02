import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Session } from '../../../../shared/api.ts';
import { sessionByline, sessionFolder, sessionLabel, sessionName } from '../../../../shared/session-name.ts';
import { useIsDesktop } from '../../hooks/useMediaQuery.ts';
import { useSessionActions } from '../../hooks/useSessionActions.ts';
import { useSessionDisplay } from '../../hooks/useSessionDisplay.ts';
import { saysLimit } from '../../lib/clock.ts';
import { usageOffer } from '../../lib/sessionUsage.ts';
import { usePlain } from '../../hooks/useTheme.ts';
import { useZen } from '../../hooks/useZen.ts';
import { displayPath, isTmuxDetached } from '../../lib/sessionState.ts';
import { ATTACHED_WORDS, switchOffer } from '../../lib/switching.ts';
import { stopOnlyDetaches, tmuxAttachCommand } from '../../lib/tmux.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { AgentTag } from '../AgentTag.tsx';
import { characterOf } from '../characters.ts';
import { InlineRename } from '../InlineRename.tsx';
import { Menu, MenuItem } from '../Menu.tsx';
import { SessionMarks } from '../SessionMarks.tsx';
import { Sprite } from '../Sprite.tsx';
import { StatusLight } from '../StatusLight.tsx';
import { StopButton, stopWords, useStopPhase, useStopQuestion } from '../StopButton.tsx';
import { useToast } from '../Toaster.tsx';
import { UsageLine, UsageSheet, useUsageLine } from '../usage/UsageSheet.tsx';
import { SessionUsageButton } from '../usage/SessionUsage.tsx';
import { SessionUsageDialog } from '../usage/SessionUsageDialog.tsx';
import { ViewerCount } from '../ViewerCount.tsx';
import { AgentName } from '../agents/AgentName.tsx';
import { copyText } from '../archive/copyText.ts';
import { WorktreesDialog } from '../git/WorktreesDialog.tsx';
import { ZenThemeRow } from '../zen/ZenThemes.tsx';
import type { DockPrefs } from './dockPrefs.ts';
import { FONT_MAX, FONT_MIN } from './useTermFontSize.ts';

export type SessionHeaderProps = {
  session: Session;
  fontSize: number;
  onFontSize: (delta: number) => void;
  /** Copies the terminal selection; omitted when there is nothing selected. */
  onCopy?: () => void;
  /** Which input bars show under the terminal, and the switch for each. */
  dock: DockPrefs & { toggle: (bar: keyof DockPrefs) => void };
  /** Phone only: the way back to the list. */
  onBack?: () => void;
  /** In a menu: the terminal's text, to select and copy; with a mouse only for a session in tmux, whose history the terminal does not have. */
  onSelectText: () => void;
  onRestart: () => void;
  onDelete: () => void;
};

const iconButton = (d: string) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
    <path d={d} />
  </svg>
);

function FontButtons({ fontSize, onFontSize }: { fontSize: number; onFontSize: (delta: number) => void }) {
  return (
    <span className="shead__font" role="group" aria-label={'Terminal font size, now ' + fontSize + ' pixels'}>
      <button type="button" onClick={() => onFontSize(-1)} disabled={fontSize <= FONT_MIN} aria-label="Smaller text" title="Smaller text">
        A−
      </button>
      <span className="shead__font-size mono" aria-hidden="true">
        {fontSize}
      </span>
      <button type="button" onClick={() => onFontSize(1)} disabled={fontSize >= FONT_MAX} aria-label="Larger text" title="Larger text">
        A+
      </button>
    </span>
  );
}

/** Shows or hides one of the input bars (desktop; the phone has them in its menu). */
function DockToggle({ icon, title, on, onToggle }: { icon: string; title: string; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={'shead__tool shead__toggle' + (on ? ' shead__toggle--on' : '')} aria-pressed={on} aria-label={title} title={title} onClick={onToggle}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
        <path d={icon} />
      </svg>
    </button>
  );
}

/**
 * The menu item that stops a session, with the same stop → stopping → kill steps as the button.
 * On a phone a stray tap is easy, so "Stop" first turns into a yes / no question in place.
 */
function StopMenuItem({ sessionId, detaches, close }: { sessionId: string; /** it is a window onto a tmux session: stopping only detaches */ detaches: boolean; close: () => void }) {
  const actions = useSessionActions();
  const words = stopWords(detaches);
  const phase = useStopPhase(sessionId);
  const question = useStopQuestion();
  if (phase === 'stopping') {
    return (
      <MenuItem danger disabled onSelect={close}>
        {words.doing}…
      </MenuItem>
    );
  }
  if (phase === 'kill') {
    return (
      <MenuItem
        danger
        onSelect={() => {
          close();
          void actions.kill(sessionId);
        }}
      >
        Kill now
      </MenuItem>
    );
  }
  if (question.asking) {
    return (
      <>
        <MenuItem onSelect={question.dismiss}>{detaches ? 'No, stay attached' : 'No, keep it running'}</MenuItem>
        <MenuItem
          danger
          onSelect={() => {
            close();
            void actions.stop(sessionId);
          }}
        >
          {detaches ? 'Yes, detach (tmux keeps running)' : 'Yes, stop it'}
        </MenuItem>
      </>
    );
  }
  return (
    <MenuItem danger onSelect={question.ask}>
      {words.verb}
    </MenuItem>
  );
}

/** The command that reaches this session from a terminal on the machine, when it runs inside a tmux session of its own. */
const attachCommandOf = (s: Session) => (s.tmux?.role === 'launch' ? tmuxAttachCommand(s.tmux.name) : null);
/** Does the session's place have anything to offer in a menu (its repository's worktrees; its history and a command to copy, in tmux)? */
const hasPlaceItems = (s: Session) => s.git !== null || s.tmux !== null;

/**
 * Menu items about where the session works: the worktrees of the repository it works in (its
 * project's, for an agent started on one), and — for one TDZ started inside tmux — the command
 * that attaches to it from any terminal, to copy.
 */
function PlaceItems({ session: s, close, onWorktrees }: { session: Session; close: () => void; onWorktrees: () => void }) {
  const notify = useToast();
  const command = attachCommandOf(s);
  return (
    <>
      {s.git && (
        <MenuItem
          onSelect={() => {
            close();
            onWorktrees();
          }}
        >
          Worktrees of this repo
        </MenuItem>
      )}
      {command && (
        <MenuItem
          onSelect={() => {
            close();
            // a page without clipboard access still gets the command to read and type
            void copyText(command).then((copied) => notify(copied ? 'Copied: ' + command : 'Could not copy. In a terminal: ' + command, copied ? 'info' : 'error'));
          }}
        >
          <span>
            Copy <span className="mono">{command}</span>
          </span>
        </MenuItem>
      )}
    </>
  );
}

/**
 * The bar above a terminal. Desktop shows everything in a row; the phone gets a slim bar
 * (back, light, name) with the rest behind a menu, so the terminal keeps the screen. A session
 * called by its title has its made-up name in small under it; the bar is as tall either way.
 * Zen mode is the phone's menu with the account beside it, on one line of text.
 */
export function SessionHeader({ session: s, fontSize, onFontSize, onCopy, dock, onBack, onSelectText, onRestart, onDelete }: SessionHeaderProps) {
  const zen = useZen();
  const plain = usePlain();
  const desktop = useIsDesktop() && !zen;
  const { home } = useSessions();
  const { display, look } = useSessionDisplay(s);
  const actions = useSessionActions();
  const [renaming, setRenaming] = useState(false);
  const [worktrees, setWorktrees] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  /** The dialog about this session's own account, limit and message for later. */
  const [ownOpen, setOwnOpen] = useState(false);
  const accounts = useAccounts();
  const own = usageOffer(s, accounts);
  /** Named by the button, so the kind's label does not show its color too. */
  const account = accounts.find(({ id }) => id === s.account);
  const { line: usage, fake: usageFake } = useUsageLine();
  const detached = isTmuxDetached(s); // (not display.state: a detached session whose agent says it needs the person reads NEEDS YOU)

  const folder = sessionFolder(s);
  const name = <InlineRename value={sessionName(s)} byline={sessionByline(s)} typed={s.named} editing={renaming} onEditingChange={setRenaming} onRename={(n) => void actions.rename(s.id, n)} />;
  const path = displayPath(folder, home);
  const light = !zen && <StatusLight state={look.light} label={display.label} className="shead__light" />;
  // what the agent said it needs ("Claude needs your permission to use Bash"): beside its state where there is room
  const said = (look.tone === 'needs' || look.tone === 'turn') && display.detail && !(s.clock && saysLimit(display.detail)) ? display.detail : null;

  const ownButton = own && <SessionUsageButton session={s} onPress={() => setOwnOpen(true)} />;

  let tools: ReactNode;
  if (desktop) {
    tools = (
      <>
        {said && (
          <span className="shead__said" title={said}>
            {said}
          </span>
        )}
        <AgentTag agent={s.agent} fake={s.fake} account={own && account ? null : s.account} />
        {s.agentPath && s.agentName && <AgentName path={s.agentPath} name={s.agentName} />}
        <span className="shead__path mono" title={folder}>
          {path}
        </span>
        {/* the marks are also the way to what the session's place offers: its repository's worktrees, the tmux command */}
        {hasPlaceItems(s) ? (
          <Menu label={s.git ? 'Branch and worktrees' : 'tmux session'} shape="wide" trigger={<SessionMarks session={s} />}>
            {(close) => (
              <>
                {s.tmux && (
                  <MenuItem
                    onSelect={() => {
                      close();
                      onSelectText();
                    }}
                  >
                    Select text from the history
                  </MenuItem>
                )}
                <PlaceItems session={s} close={close} onWorktrees={() => setWorktrees(true)} />
                {switchOffer(s, accounts) === 'attached' && (
                  <MenuItem disabled onSelect={close}>
                    {ATTACHED_WORDS}
                  </MenuItem>
                )}
              </>
            )}
          </Menu>
        ) : (
          <SessionMarks session={s} className="shead__marks" />
        )}
        <span className="shead__spacer" />
        <ViewerCount count={s.viewers} />
        <span className="shead__dims mono" title="Terminal size (columns × rows)">
          {s.cols}×{s.rows}
        </span>
        {onCopy && (
          <button type="button" className="shead__tool" onClick={onCopy} title="Copy the selected text">
            Copy
          </button>
        )}
        {ownButton}
        <FontButtons fontSize={fontSize} onFontSize={onFontSize} />
        <DockToggle icon="M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10" title="Key bar: Esc, Ctrl, arrows…" on={dock.keys} onToggle={() => dock.toggle('keys')} />
        <DockToggle icon="M4 5h16v10H9l-5 4zM8 9h8M8 12h5" title="Compose bar: write a message, send it in one go" on={dock.compose} onToggle={() => dock.toggle('compose')} />
        {/* one stray click must not end an agent's work: asked first, as on the cards (detaching ends nothing, so it is not) */}
        {display.alive && <StopButton sessionId={s.id} sessionName={sessionLabel(s)} detaches={stopOnlyDetaches(s)} confirm={!stopOnlyDetaches(s)} />}
      </>
    );
  } else {
    tools = (
      <>
        <span className="shead__spacer" />
        {!zen && <ViewerCount count={s.viewers} />}
        {ownButton}
        <Menu label="Session actions" trigger={iconButton('M5 12h.01M12 12h.01M19 12h.01')}>
          {(close) => (
            <>
              <div className="menu__note">
                <AgentTag agent={s.agent} fake={s.fake} account={own && account ? null : s.account} />
                {s.agentPath && s.agentName && <AgentName path={s.agentPath} name={s.agentName} />}
                <span>{path}</span>
                <span>
                  {s.cols}×{s.rows}
                </span>
                <SessionMarks session={s} />
              </div>
              {zen && onCopy && (
                <MenuItem
                  onSelect={() => {
                    close();
                    onCopy();
                  }}
                >
                  Copy
                </MenuItem>
              )}
              {!zen && usage.length > 0 && (
                <MenuItem
                  onSelect={() => {
                    close();
                    setUsageOpen(true);
                  }}
                >
                  Usage
                  <span className="shead__usage-line">
                    <UsageLine line={usage} fake={usageFake} />
                  </span>
                </MenuItem>
              )}
              {own && s.switching?.phase !== 'switching' && (
                <MenuItem
                  onSelect={() => {
                    close();
                    setOwnOpen(true);
                  }}
                >
                  {own === 'later' ? 'Send later' : 'Account'}
                  {account && <span className="shead__usage-line">{account.name}</span>}
                </MenuItem>
              )}
              <div className="menu__note">
                <span>{plain ? 'Text size' : 'TEXT SIZE'}</span>
                <FontButtons fontSize={fontSize} onFontSize={onFontSize} />
              </div>
              {zen && <ZenThemeRow />}
              {/* (with a mouse the terminal's own text is selected where it stands) */}
              {(!zen || s.tmux) && (
                <MenuItem
                  onSelect={() => {
                    close();
                    onSelectText();
                  }}
                >
                  {zen ? 'Select text from the history' : 'Select text'}
                </MenuItem>
              )}
              <MenuItem
                onSelect={() => {
                  close();
                  dock.toggle('keys');
                }}
              >
                {dock.keys ? 'Hide key bar' : 'Show key bar'}
              </MenuItem>
              <MenuItem
                onSelect={() => {
                  close();
                  dock.toggle('compose');
                }}
              >
                {dock.compose ? 'Hide compose bar' : 'Show compose bar'}
              </MenuItem>
              <MenuItem
                onSelect={() => {
                  close();
                  setRenaming(true);
                }}
              >
                Rename
              </MenuItem>
              <PlaceItems session={s} close={close} onWorktrees={() => setWorktrees(true)} />
              {display.alive ? (
                <StopMenuItem sessionId={s.id} detaches={stopOnlyDetaches(s)} close={close} />
              ) : (
                <>
                  <MenuItem
                    onSelect={() => {
                      close();
                      onRestart();
                    }}
                  >
                    {detached ? 'Re-attach' : 'Restart'}
                  </MenuItem>
                  <MenuItem
                    danger
                    onSelect={() => {
                      close();
                      onDelete();
                    }}
                  >
                    Delete
                  </MenuItem>
                </>
              )}
            </>
          )}
        </Menu>
      </>
    );
  }

  return (
    <>
      <header className={'shead shead--' + look.tone}>
        {onBack && (
          <button type="button" className="shead__back" onClick={onBack} aria-label="Back to sessions">
            {iconButton('M14 6l-6 6 6 6')}
          </button>
        )}
        {/* a still: who this terminal belongs to and how it is, at no cost while you work in it */}
        <Sprite character={characterOf(s.agent)} state={look.sprite} scale={1} paused className="shead__who" />
        {light}
        {name}
        {tools}
      </header>
      {/* (beside the header, not in it: the header's compact button sizes are not for a dialog) */}
      {usageOpen && <UsageSheet onClose={() => setUsageOpen(false)} />}
      {ownOpen && <SessionUsageDialog session={s} onClose={() => setOwnOpen(false)} />}
      {worktrees && <WorktreesDialog dir={s.project ?? folder} onClose={() => setWorktrees(false)} />}
    </>
  );
}
