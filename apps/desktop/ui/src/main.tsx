import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PRODUCT_NAME, PRODUCT_VERSION } from './app/product';
import './theme/tokens.css';
import './theme/base.css';
import './components/ui/ui.css';
import './layout.css';

document.title = `${PRODUCT_NAME} ${PRODUCT_VERSION}`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
