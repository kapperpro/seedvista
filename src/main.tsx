import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './index.css';

// Lets the program know that it is still needed.
new EventSource('/engine/attend');

// Ctrl and the wheel would shrink the whole page instead of zooming the world.
window.addEventListener('wheel', event => { if (event.ctrlKey) event.preventDefault(); }, { passive: false });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
