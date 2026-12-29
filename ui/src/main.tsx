import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/base.css';
import './styles/workspace.css';
import './styles/details.css';
import './styles/motion.css';
import './styles/aurora.css';
import './styles/enrollment.css';
import { App } from './App';

function syncMotion() {
  document.documentElement.toggleAttribute('data-hidden', document.hidden);
}
document.addEventListener('visibilitychange', syncMotion);
syncMotion();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
