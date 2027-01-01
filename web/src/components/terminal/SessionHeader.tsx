import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Account, Session } from '../../../../shared/api.ts';
import { sessionByline, sessionFolder, sessionLabel, sessionName } from '../../../../shared/session-name.ts';
import { useIsDesktop } from '../../hooks/useMediaQuery.ts';
import { useSessionActions } from '../../hooks/useSessionActions.ts';
import { useSessionDisplay } from '../../hooks/useSessionDisplay.ts';
import { clockLook, clockOf, saysLimit, takesClock } from '../../lib/clock.ts';
import { usePlain } from '../../hooks/useTheme.ts';
import { useZen } from '../../hooks/useZen.ts';
import { accountsOf } from '../../lib/accounts.ts';
import { displayPath, isTmuxDetached } from '../../lib/sessionState.ts';
import { ATTACHED_WORDS, switchOffer } from '../../lib/switching.ts';
import { stopOnlyDetaches, tmuxAttachCommand } from '../../lib/tmux.ts';
import { WARN_PERCENT } from '../../lib/usage.ts';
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
import { UsageMark } from '../usage/UsageFigure.tsx';
import { ViewerCount } from '../ViewerCount.tsx';
import { SwitchAccountDialog } from '../accounts/SwitchAccount.tsx';
import { AgentName } from '../agents/AgentName.tsx';
import { ClockDialog } from '../clock/ClockDialog.tsx';
import { ClockIcon, ClockMark } from '../clock/ClockMark.tsx';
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

/**
 * The account the session is on; a press chooses another. The names of all of them lie in one place, one shown, so the button
 * is as wide whichever it is and nothing moves with a switch.
 */
function AccountButton({ account, all, disabled, onPress }: { account: Account; all: readonly Account[]; disabled: boolean; onPress: () => void }) {
  const label = 'Switch account (now on ' + account.name + ')';
  return (
    <button type="button" className="shead__tool shead__switch" onClick={onPress} disabled={disabled} title={label} aria-label={label}>
      <UsageMark of={account} />
      <span className="shead__accounts">
        {all.map(({ id, name }) => (
          <span key={id} className={id === account.id ? 'is-shown' : undefined}>
            {name}
          </span>
        ))}
      </span>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
        <path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" />
      </svg>
    </button>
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

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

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
  const { display, look, now } = useSessionDisplay(s);
  const actions = useSessionActions();
  const [renaming, setRenaming] = useState(false);
  const [worktrees, setWorktrees] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [clockOpen, setClockOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const accounts = useAccounts();
  const offer = switchOffer(s, accounts);
  /** Named by the switch, so the kind's label does not show its color too. */
  const account = offer === 'yes' ? accounts.find(({ id }) => id === s.account) : undefined;
  const between = s.switching?.phase === 'switching';
  const { line: usage, all: everyUsage, fake: usageFake } = useUsageLine();
  const detached = isTmuxDetached(s); // (not display.state: a detached session whose agent says it needs the person reads NEEDS YOU)

  const folder = sessionFolder(s);
  const name = <InlineRename value={sessionName(s)} byline={sessionByline(s)} typed={s.named} editing={renaming} onEditingChange={setRenaming} onRename={(n) => void actions.rename(s.id, n)} />;
  const path = displayPath(folder, home);
  const light = !zen && <StatusLight state={look.light} label={display.label} className="shead__light" />;
  // what the agent said it needs ("Claude needs your permission to use Bash"): beside its state where there is room
  const said = (look.tone === 'needs' || look.tone === 'turn') && display.detail && !(s.clock && saysLimit(display.detail)) ? display.detail : null;

  // the mark is the way to change it; without one there is a quiet button on the desktop, and a line in the menu of the phone and of zen mode
  const set = clockOf(s);
  const clock = set && !zen && (
    <button type="button" className={'shead__tool shead__clock shead__clock--' + set.state} title={clockLook(set, now).words} onClick={() => setClockOpen(true)}>
      <ClockMark session={s} short={desktop ? 'narrow' : true} />
    </button>
  );

  const accountButton = account && <AccountButton account={account} all={accountsOf(accounts, account.cli)} disabled={between} onPress={() => setSwitching(true)} />;

  let tools: ReactNode;
  if (desktop) {
    tools = (
      <>
        {clock}
        {said && (
          <span className="shead__said" title={said}>
            {said}
          </span>
        )}
        <AgentTag agent={s.agent} fake={s.fake} account={account ? null : s.account} />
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
                {offer === 'attached' && (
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
        {accountButton}
        <FontButtons fontSize={fontSize} onFontSize={onFontSize} />
        {!clock && takesClock(s) && (
          <button type="button" className="shead__tool shead__toggle shead__later" aria-label="Send later" title="Send later" onClick={() => setClockOpen(true)}>
            <ClockIcon size={17} />
          </button>
        )}
        <DockToggle icon="M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10" title="Key bar: Esc, Ctrl, arrows…" on={dock.keys} onToggle={() => dock.toggle('keys')} />
        <DockToggle icon="M4 5h16v10H9l-5 4zM8 9h8M8 12h5" title="Compose bar: write a message, send it in one go" on={dock.compose} onToggle={() => dock.toggle('compose')} />
        {/* one stray click must not end an agent's work: asked first, as on the cards (detaching ends nothing, so it is not) */}
        {display.alive && <StopButton sessionId={s.id} sessionName={sessionLabel(s)} detaches={stopOnlyDetaches(s)} confirm={!stopOnlyDetaches(s)} />}
      </>
    );
  } else {
    // Only when it is worth knowing: how much is left for this very session. It sits inside the menu's button, so it moves nothing.
    const own = !zen && everyUsage.find((u) => u.id === s.account && u.percent !== null && u.percent >= WARN_PERCENT && !u.stale && display.alive);
    tools = (
      <>
        <span className="shead__spacer" />
        {clock}
        {zen ? accountButton : <ViewerCount count={s.viewers} />}
        <Menu
          label={'Session actions' + (own ? '. Usage: ' + own.words : '')}
          trigger={iconButton('M5 12h.01M12 12h.01M19 12h.01')}
          badge={own && <span className={'shead__usage mono unum unum--' + (own.tone === 'high' ? 'high' : 'warn')}>{own.figure}</span>}
        >
          {(close) => (
            <>
              <div className="menu__note">
                <AgentTag agent={s.agent} fake={s.fake} account={account ? null : s.account} />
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
              {(set || takesClock(s)) && !between && (
                <MenuItem
                  onSelect={() => {
                    close();
                    setClockOpen(true);
                  }}
                >
                  {set ? sentence(clockLook(set, now).figure) : 'Send later'}
                </MenuItem>
              )}
              {offer !== null && !(zen && account) && (
                <MenuItem
                  disabled={offer === 'attached' || between}
                  onSelect={() => {
                    close();
                    setSwitching(true);
                  }}
                >
                  {account ? 'Account: ' + account.name : ATTACHED_WORDS}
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
      {clockOpen && <ClockDialog session={s} onClose={() => setClockOpen(false)} />}
      {switching && <SwitchAccountDialog session={s} onClose={() => setSwitching(false)} />}
      {worktrees && <WorktreesDialog dir={s.project ?? folder} onClose={() => setWorktrees(false)} />}
    </>
  );
}
