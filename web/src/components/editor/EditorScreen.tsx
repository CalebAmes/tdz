import type { ReactNode } from 'react';
import { useIsDesktop } from '../../hooks/useMediaQuery.ts';
import { useLockedPage, useVisualViewportVars } from '../../hooks/useVisualViewport.ts';
import './EditorScreen.css';

/**
 * The frame an editor page sits in. Desktop: it fills the content pane (App gives editor routes
 * the same "fill" frame as the terminal, see EDITOR_ROUTES there). Phone: the whole screen,
 * pinned to the visual viewport so the bar with SAVE and the status line stay above the
 * on-screen keyboard.
 */
export function EditorScreen({ children }: { children: ReactNode }) {
  const desktop = useIsDesktop();
  useVisualViewportVars(!desktop);
  useLockedPage(!desktop);
  return <div className={'edscreen' + (desktop ? '' : ' edscreen--solo')}>{children}</div>;
}
