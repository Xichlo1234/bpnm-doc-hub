import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import '../../../ui-kit/kim-tho/tokens.css';
import '../../../ui-kit/kim-tho/buttons.css';
import '../styles/kim-tho-app-buttons.css';
import '../styles/index.css';
import '../styles/theme-kim-tho.css';
import '../styles/guide.css';

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(console.error);
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
