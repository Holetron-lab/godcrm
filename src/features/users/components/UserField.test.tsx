import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { PublicViewProvider } from '@/features/public/PublicViewContext';
import { UserCell, UserSelect } from './UserField';

const query = vi.hoisted(() => ({ data: [{ id: 8, name: 'Agent', user_type: 'agent', agent_icon: '🕵️', agent_color: '#16803d' }], isPending: false, isLoading: false, isError: false, refetch: vi.fn() }));
const lookup = vi.hoisted(() => vi.fn((_enabled: boolean, _tableId?: string | number) => query));
vi.mock('../hooks/useTableUsers', () => ({ useTableUsers: lookup }));
afterEach(() => { cleanup(); query.isError = false; query.isLoading = false; query.isPending = false; vi.clearAllMocks(); });

it('resolves numeric and string IDs, keeps unknown IDs visible', () => {
  render(<UserCell value={[8, '8', 404]} />);
  expect(screen.getAllByText('Agent')).toHaveLength(2);
  expect(screen.getByText('#404')).toBeVisible();
});

it('does not expose cached identities or enable fetching in public/raw views', () => {
  render(<><PublicViewProvider readOnly publicSlug="fixture"><UserCell value={8} /></PublicViewProvider><UserCell value={8} rawMode /></>);
  expect(screen.queryByText('Agent')).not.toBeInTheDocument();
  expect(screen.getAllByText('8')).toHaveLength(2);
  expect(lookup.mock.calls.every(args => args[0] === false)).toBe(true);
});

it.each(['loading', 'error'] as const)('preserves the selected ID during %s and prevents edits', state => {
  query.isLoading = state === 'loading';
  query.isPending = state === 'loading';
  query.isError = state === 'error';
  const onChange = vi.fn();
  render(<LanguageProvider><UserSelect tableId="17" label="Owner" value="404" onChange={onChange} /></LanguageProvider>);
  expect(screen.getByRole('combobox', { name: 'Owner' })).toBeDisabled();
  expect(screen.getByText('#404')).toBeVisible();
  expect(screen.getByRole(state === 'error' ? 'alert' : 'status')).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
});

it('offers a retry after a load error', async () => {
  query.isError = true;
  render(<LanguageProvider><UserSelect tableId="17" label="Owner" value="8" onChange={vi.fn()} /></LanguageProvider>);
  await userEvent.click(screen.getByRole('button', { name: /Retry|Повторить/ }));
  expect(query.refetch).toHaveBeenCalledOnce();
});

it('disables the picker for read-only fields', () => {
  render(<LanguageProvider><UserSelect tableId="17" label="Owner" value="8" disabled onChange={vi.fn()} /></LanguageProvider>);
  expect(screen.getByRole('combobox', { name: 'Owner' })).toBeDisabled();
});
