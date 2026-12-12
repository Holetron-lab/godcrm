import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { ThemeProvider } from '@/shared/hooks/useTheme';
import { AIChatStubProvider } from '@/features/ai-chat/context/AIChatContext';
import { useAuthStore } from '@/features/auth/store/authStore';
import TableViewPage from '@/pages/tables/TableViewPage';

useAuthStore.setState({ user: { id: 'fixture', name: 'Fixture', email: 'fixture@example.test', role: 'admin' }, initialized: true });
const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get('theme') || 'light';
document.documentElement.lang = query.get('locale') || 'en';
localStorage.setItem('god-crm-language', document.documentElement.lang);
localStorage.setItem('god-crm-theme', document.documentElement.dataset.theme);
createRoot(document.getElementById('root')!).render(
  <MemoryRouter initialEntries={['/tables/1708' + (query.get('page') ? '?page=3' : '')]}>
    <ThemeProvider><LanguageProvider><QueryClientProvider client={client}><AIChatStubProvider>
      <main className="h-screen p-4"><Routes><Route path="/tables/:tableId" element={<TableViewPage />} /></Routes></main>
    </AIChatStubProvider></QueryClientProvider></LanguageProvider></ThemeProvider>
  </MemoryRouter>,
);
