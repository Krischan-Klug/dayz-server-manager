import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ConfirmProvider } from './confirm';
import { NotifyProvider } from './hooks';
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
