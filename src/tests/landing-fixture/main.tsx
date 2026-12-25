import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@/shared/hooks/useTheme';
import LandingPage from '@/pages/landing/LandingPage';

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
client.setQueryData(['building-in-public', 3], [{
  id: 1, title: 'Fixture post', excerpt: 'Original article text', date: '2026-12-01',
  tag: null, href: '/blog/fixture',
}]);
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><ThemeProvider><BrowserRouter>
    <LandingPage />
  </BrowserRouter></ThemeProvider></QueryClientProvider>,
);
