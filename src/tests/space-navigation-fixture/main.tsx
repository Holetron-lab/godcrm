import '../../styles/index.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { HeaderBreadcrumbs } from '@/shared/components/layout/HeaderBreadcrumbs';
import { DeleteSpaceModal } from '@/features/spaces/components/DeleteSpaceModal';
import { useSpacesStore, useSpaces } from '@/features/spaces/store/spacesStore';
import { spacesApi } from '@/features/spaces/api/spacesApi';

localStorage.setItem('god-crm-language', 'en');
const spaces = [77, 88].map(id => ({ id, name: `Space ${id}`, type: 'business' as const, owner_id: 1, created_at: '', updated_at: '' }));
useSpacesStore.setState({ spaces });
// Model the store update unmounting the caller before mutation settlement.
spacesApi.delete = async (id) => {
  flushSync(() => useSpacesStore.getState().removeSpace(id));
  await new Promise(resolve => setTimeout(resolve, 20));
};
function Fixture() {
  const available = useSpaces();
  const [selected, setSelected] = useState(77);
  const [open, setOpen] = useState(false);
  const space = available.find(item => item.id === selected);
  const location = useLocation();
  return <main className="p-4">
    <h1>Space navigation regression</h1>
    <nav aria-label="Breadcrumbs" className="flex gap-2">
      <HeaderBreadcrumbs t={key => key === 'nav.mail' ? 'Mail' : key} pathname="/mail" currentSpace={space ?? null}
        displayProject={null} currentTable={null} currentWidgetId={null} currentWidget={null} />
    </nav>
    <button onClick={() => setOpen(true)}>Delete selected space</button>
    <button onClick={() => setSelected(88)}>Select next space</button>
    <output aria-label="Dialog state">{String(open)}</output>
    <output aria-label="Location">{location.pathname}</output>
    {space && <DeleteSpaceModal open={open} onOpenChange={setOpen} space={space} />}
  </main>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><QueryClientProvider client={new QueryClient()}><MemoryRouter><Fixture /></MemoryRouter></QueryClientProvider></LanguageProvider>);
