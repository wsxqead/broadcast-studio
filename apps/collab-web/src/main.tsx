import { createRoot } from 'react-dom/client';
import { JoinPage } from './JoinPage';
import { startSourcePage } from './source';
import './styles.css';

const root = document.getElementById('root')!;
// The source page is shown by a browser source of the host: no React, nothing but the picture.
if (location.pathname === '/source') startSourcePage(root);
else createRoot(root).render(<JoinPage />);
