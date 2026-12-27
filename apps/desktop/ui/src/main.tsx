import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PRODUCT_VERSION } from './app/product';
import { BRAND_NAME_EN } from './brand/brand';
import './theme/tokens.css';
import './theme/accessibility.css';
import './theme/base.css';
import './components/ui/ui.css';
import './layout.css';

document.title = `${BRAND_NAME_EN} ${PRODUCT_VERSION}`;

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
