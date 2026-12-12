import '../../styles/index.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { EditTableModal } from '@/features/tables/components/EditTableModal';

const params = new URLSearchParams(location.search);
localStorage.setItem('god-crm-language', params.get('language') || 'en');
document.documentElement.dataset.theme = params.get('theme') || 'dark';
const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
function Fixture() {
  const [open, setOpen] = useState(false);
  return <main className="p-4">
    <h1>Table sort settings</h1>
    <button onClick={() => setOpen(true)}>Edit table</button>
    <EditTableModal open={open} onOpenChange={setOpen} tableId={42} />
  </main>;
}
createRoot(document.getElementById('root')!).render(
  <MemoryRouter><LanguageProvider><QueryClientProvider client={client}><Fixture /></QueryClientProvider></LanguageProvider></MemoryRouter>,
);
