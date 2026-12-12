import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { DropdownMenu } from '@/shared/components/ui/DropdownMenu';
import { DeleteProjectModal } from '../components/DeleteProjectModal';
import { DeleteSpaceModal } from '@/features/spaces/components/DeleteSpaceModal';
import { useSpacesStore } from '@/features/spaces/store/spacesStore';
import type { SpaceModel } from '@/features/spaces/types/space.types';

type Kind = 'project' | 'space';

const spaceModel = (id: number, name: string): SpaceModel => ({
  id, name, owner_id: 1, type: 'personal', created_at: '', updated_at: '',
});

function Harness({ kind }: { kind: Kind }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  return <>
    <output aria-label="Location">{location.pathname}</output>
    <DropdownMenu trigger={<button>Actions</button>} items={[
      { label: 'Delete', value: 'delete', onSelect: () => setOpen(true) },
    ]} />
    {kind === 'project'
      ? <DeleteProjectModal open={open} onOpenChange={setOpen} project={{ id: 42, name: 'Example', space_id: 7 }} />
      : <DeleteSpaceModal open={open} onOpenChange={setOpen} space={{ id: 42, name: 'Example' }} />}
  </>;
}

function setup(kind: Kind) {
  localStorage.setItem('god-crm-language', 'en');
  useSpacesStore.setState({ spaces: [spaceModel(42, 'Example'), spaceModel(7, 'Archive')] });
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(<LanguageProvider><QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/original']}><Harness kind={kind} /></MemoryRouter>
  </QueryClientProvider></LanguageProvider>);
  return userEvent.setup();
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSpacesStore.setState({ spaces: [] });
});

describe.each(['project', 'space'] as const)('%s deletion', kind => {
  it('announces a server failure, keeps focus inside, and restores the surviving menu trigger', async () => {
    let respond!: (value: Response) => void;
    const request = vi.fn(() => new Promise<Response>(resolve => { respond = resolve; }));
    vi.stubGlobal('fetch', request);
    const user = setup(kind);
    const opener = screen.getByRole('button', { name: 'Actions' });
    await user.click(opener);
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const input = screen.getByRole('textbox');
    expect(input).toHaveAccessibleName(/To confirm deletion, type delete below/);
    await user.type(input, 'delete');
    await user.click(screen.getByRole('button', { name: /Delete Forever/ }));
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    const message = `Could not delete the ${kind}`;
    await act(async () => respond(new Response(JSON.stringify({ error: { code: 'DELETE_ERROR', message } }), {
      status: 500, headers: { 'Content-Type': 'application/json' },
    })));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByLabelText('Location')).toHaveTextContent('/original');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(`/api/v3/${kind}s/42`, expect.objectContaining({ method: 'DELETE' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(opener).toHaveFocus());
    await user.click(opener);
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('warns about permanent child deletion and navigates only after success', async () => {
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), {
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', request);
    const user = setup(kind);
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.getByRole('dialog')).toHaveTextContent(kind === 'project' ? /All tables, dashboards/ : /All projects, tables, dashboards/);
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/Only empty/);
    if (kind === 'space') {
      expect(screen.getByRole('dialog')).toHaveTextContent(/Chats, messages and agent jobs will be preserved/);
      expect(screen.getByRole('radio', { name: /Leave chats without a space/ })).toBeChecked();
    }
    const submit = screen.getByRole('button', { name: /Delete Forever/ });
    expect(submit).toBeDisabled();
    await user.type(screen.getByRole('textbox'), 'delete');
    await user.click(submit);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Location')).toHaveTextContent(kind === 'project' ? '/spaces/7/dashboard' : '/spaces');
    if (kind === 'space') {
      expect(request).toHaveBeenCalledWith('/api/v3/spaces/42', expect.objectContaining({
        method: 'DELETE', body: JSON.stringify({ conversationAction: 'detach' }),
      }));
    }
  });
});

it('moves preserved chats to the selected destination space', async () => {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), {
    headers: { 'Content-Type': 'application/json' },
  }));
  vi.stubGlobal('fetch', request);
  const user = setup('space');
  await user.click(screen.getByRole('button', { name: 'Actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
  await user.click(screen.getByRole('radio', { name: /Move chats to another space/ }));
  await user.type(screen.getByRole('textbox'), 'delete');
  const submit = screen.getByRole('button', { name: /Delete Forever/ });
  expect(submit).toBeDisabled();
  await user.click(screen.getByRole('combobox', { name: 'Destination space' }));
  await user.click(screen.getByRole('option', { name: 'Archive' }));
  expect(submit).toBeEnabled();
  await user.click(submit);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(request).toHaveBeenCalledWith('/api/v3/spaces/42', expect.objectContaining({
    method: 'DELETE',
    body: JSON.stringify({ conversationAction: 'move', targetSpaceId: 7 }),
  }));
});
