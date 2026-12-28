import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/inter/400.css';
import '@fontsource/inter/400-italic.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/500-italic.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/600-italic.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/700-italic.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/400-italic.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/500-italic.css';
import 'katex/dist/katex.min.css';
import './styles.css';
import { App } from './App';
import { AppErrorBoundary } from './shell/AppErrorBoundary';
import { applyDesignTokens } from './lib/apply-design-tokens';
import { applyCachedAppearance, prefersDarkNow } from './lib/apply-appearance';

document.documentElement.dataset['platform'] = window.noteforest?.platform ?? 'darwin';
// Geometry tokens become root custom properties before the first render; the
// stylesheet only reads `var(--nf-*)` for them.
applyDesignTokens();
// Apply the last resolved appearance (or defaults on first run) synchronously
// before the first paint so there is no dark/light or accent flash while
// `settings.json` loads during bootstrap.
applyCachedAppearance({ prefersDark: prefersDarkNow() });

const container = document.getElementById('root');
if (container === null) throw new Error('missing #root');
createRoot(container).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
