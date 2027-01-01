import '../../styles/index.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { EditSpaceModal } from '@/features/spaces/components/EditSpaceModal';

// Every API response is local; unexpected requests fail the smoke.
window.fetch = async (input, init) => {
  const path = String(input);
  if (init?.method && init.method !== 'GET') throw new Error(`Unexpected write: ${path}`);
  if (path.endsWith('/tree')) return Response.json({ data: [] });
  if (path.endsWith('/spaces-order')) return Response.json({ data: { spacesOrder: {} } });
  if (path.endsWith('/visibility')) return Response.json({ data: { visibility: 'internal', has_password: false } });
  if (path.endsWith('/connectors/catalogue')) return Response.json({ data: { types: Array.from({ length: 30 }, (_, i) => ({
    slug: `provider-${i}`, display_name: `Provider ${i + 1}`, icon: '🔌', auth_kind: 'api_key', fields: [],
    scopes_default: [], scopes_choices: [], refresh_supported: false,
  })) } });
  if (path.endsWith('/connectors')) return Response.json({ data: { connectors: [] } });
  throw new Error(`Unexpected request: ${path}`);
};
localStorage.setItem('god-crm-language', 'en');
function Fixture() {
  const [open, setOpen] = useState(true);
  return <main><h1>Space settings</h1><button onClick={() => setOpen(true)}>Edit space</button>
    <EditSpaceModal open={open} onOpenChange={setOpen} space={{ id: 11, name: 'Development', type: 'business' }} />
  </main>;
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <LanguageProvider><MemoryRouter><Fixture /></MemoryRouter></LanguageProvider>
  </QueryClientProvider>
);
