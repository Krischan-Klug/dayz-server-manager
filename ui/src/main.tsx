// The shared stylesheet first, so the stylesheets of the pages come after it and build on it.
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { NotifyProvider } from './async';
import { ConfirmProvider } from './dialog';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <NotifyProvider>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </NotifyProvider>
  </StrictMode>,
);
