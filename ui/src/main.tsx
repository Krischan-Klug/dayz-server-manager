import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { NotifyProvider } from './async';
import { ConfirmProvider } from './confirm';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <NotifyProvider>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </NotifyProvider>
  </StrictMode>,
);
