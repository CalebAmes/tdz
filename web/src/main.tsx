import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

// Fonts are bundled from npm packages; nothing is loaded from the network at runtime.
// Display, labels and UI text: Latin only. The heavy Japanese face is declared in fonts.css (kana only).
import '@fontsource/anton/latin-400.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/ibm-plex-sans-condensed/latin-400.css';
import '@fontsource/ibm-plex-sans-condensed/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';
import './styles/fonts.css'; // JetBrains Mono complete, symbol fallbacks, the Japanese display face

import './styles/tokens.css';
import './styles/zen-themes.css';
import './styles/themes.css'; // after it: four themes start from zen's colors
import './styles/base.css';
import './styles/effects.css';

import { App } from './App.tsx';
import { applyFxMode, readFxMode } from './hooks/useFx.tsx';
import { isPlain } from './hooks/useTheme.ts';
import { applyZen } from './hooks/useZen.ts';
// after the components' own
import './styles/plain.css';
import './styles/quiet.css';
import './styles/zen.css';

// Set the look and the effects switch before the first paint.
applyZen();
applyFxMode(isPlain() ? 'calm' : readFxMode());

// Without transitions a new address is drawn within the event that asked for it. As a transition it
// would come a moment later, and keys typed right after switching sessions would still go to the
// terminal that was left.
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <BrowserRouter useTransitions={false}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
