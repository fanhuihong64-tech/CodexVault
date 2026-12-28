import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/base.css';
import './styles/workspace.css';
import './styles/details.css';
import { App } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
