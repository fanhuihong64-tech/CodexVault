import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/index.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import './styles.css';
import './styles/theme-dark.generated.css';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

// Apply the last resolved theme before the first paint to avoid a light flash in dark mode.
try {
  const savedTheme = localStorage.getItem('codexvault.theme');
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.dataset.theme = savedTheme;
    document.documentElement.style.colorScheme = savedTheme;
  }
} catch {
  // Storage is optional.
}

window.addEventListener('error', (event) => {
  void window.codexvault
    ?.reportClientError({
      message: event.message || 'window error',
      ...(event.error instanceof Error && event.error.stack ? { stack: event.error.stack } : {})
    })
    .catch(() => undefined);
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  void window.codexvault
    ?.reportClientError({
      message: reason instanceof Error ? reason.message : String(reason),
      ...(reason instanceof Error && reason.stack ? { stack: reason.stack } : {})
    })
    .catch(() => undefined);
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
