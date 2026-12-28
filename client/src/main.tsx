import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { followTaps } from './notifications';
import { applyTheme } from './prefs';
import './styles.css';
import { trackKeyboard } from './ui/hooks';

const onHomeScreen = (navigator as { standalone?: boolean }).standalone === true;
document.documentElement.toggleAttribute('data-home-screen', onHomeScreen);
applyTheme();
trackKeyboard();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  followTaps();
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
