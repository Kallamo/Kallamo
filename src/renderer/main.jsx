import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { loadLayout } from './features/layout/layout-store';

// Self-hosted fonts (bundled by Vite, served from the app origin instead of Google's CDN)
import '@fontsource-variable/inter';
import '@fontsource-variable/inter/wght-italic.css';
import '@fontsource-variable/merriweather';
import '@fontsource-variable/merriweather/wght-italic.css';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/jetbrains-mono/wght-italic.css';

import './index.css';

// The window stays hidden until the app is ready, so waiting for the layout costs no blank frame.
loadLayout(window.electronAPI).finally(() => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );
});
