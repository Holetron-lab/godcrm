import { createElement, type ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReactMarkdown from 'react-markdown';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { TextCell } from '../TextCell';

vi.mock('react-markdown', async importOriginal => {
  const actual = await importOriginal<typeof import('react-markdown')>();
  return { ...actual, default: vi.fn((props: ComponentProps<typeof actual.default>) => createElement(actual.default, props)) };
});

const content = '- [ ] First\n- [x] Second';
let client: QueryClient;
const view = (onValueChange?: (value: string) => void, value = content) => (
  <QueryClientProvider client={client}><LanguageProvider>
    <TextCell value={value} cellFormat={{ mode: 'markdown' }} onValueChange={onValueChange} />
  </LanguageProvider></QueryClientProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem('god-crm-language', 'en');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => { cleanup(); client.clear(); });

it('does not reparse unchanged markdown on parent updates and calls the latest handler', async () => {
  const initial = vi.fn();
  const latest = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(view(initial));
  const parses = vi.mocked(ReactMarkdown).mock.calls.length;
  const checkboxes = screen.getAllByRole('checkbox');

  rerender(view(latest));
  rerender(view(latest));
  expect(vi.mocked(ReactMarkdown).mock.calls).toHaveLength(parses);
  expect(screen.getAllByRole('checkbox')[1]).toBe(checkboxes[1]);
  await user.click(checkboxes[1]);
  expect(initial).not.toHaveBeenCalled();
  expect(latest).toHaveBeenLastCalledWith('- [ ] First\n- [ ] Second');
});

it('renders new content and toggles using its current checkbox order', async () => {
  const changed = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(view(changed));
  rerender(view(changed, '- [x] Replacement'));
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  expect(screen.getByRole('checkbox')).toBeChecked();
  await user.click(screen.getByRole('checkbox'));
  expect(changed).toHaveBeenLastCalledWith('- [ ] Replacement');
});

it('preserves readonly transitions without retaining an old write callback', async () => {
  const changed = vi.fn();
  const user = userEvent.setup();
  const { rerender } = render(view());
  expect(screen.getAllByRole('checkbox')[0]).toHaveAttribute('readonly');
  rerender(view(changed));
  await user.click(screen.getAllByRole('checkbox')[0]);
  expect(changed).toHaveBeenCalledOnce();
  changed.mockClear();
  rerender(view());
  expect(screen.getAllByRole('checkbox')[0]).toHaveAttribute('readonly');
  await user.click(screen.getAllByRole('checkbox')[0]);
  expect(changed).not.toHaveBeenCalled();
});
