import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { LandingView } from './view';
import '@/styles/index.css';

// Only "/" belongs to this bundle. Let the server handle docs, blog and auth
// even when a nested component uses React Router's Link.
document.addEventListener('click', event => {
  const link = event.target instanceof Element && event.target.closest('a[href]');
  if (link instanceof HTMLAnchorElement && link.origin === location.origin && link.pathname !== '/') {
    event.stopPropagation();
  }
}, true);

createRoot(document.getElementById('root')!).render(<BrowserRouter><LandingView /></BrowserRouter>);
