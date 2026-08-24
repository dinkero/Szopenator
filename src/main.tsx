import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import './ui/theme/theme.css';
/*
 * The former `components.css` covered five unrelated screens in one 1,980-line
 * file, which made it the single file every visual change had to touch. Split by
 * owner so screens can be restyled independently; import order is unchanged, so
 * the cascade is identical.
 */
import './ui/theme/shell.css';
import './ui/theme/midi.css';
import './ui/theme/home.css';
import './ui/theme/drill.css';
import './ui/theme/results.css';
import './ui/theme/settings.css';
import './ui/theme/progression.css';

const container = document.getElementById('root');
if (!container) throw new Error('Root container #root is missing from index.html');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
