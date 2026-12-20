import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { CardDetailModal } from '../CardDetailModal';
import type { ColumnModel } from '@/features/tables/types/table.types';

vi.mock('@/shared/hooks/useRowChat', () => ({ useRowChat: () => ({ messages: [], isLoading: false, sendMessage: vi.fn(), isSending: false }) }));
vi.mock('@/shared/components/MarkdownPreview', () => ({ MarkdownPreview: ({ content }: { content: string }) => <p>{content}</p> }));
const columns: ColumnModel[] = [
  { id: '1', name: 'summary', displayName: 'Описание', type: 'text', config: {} },
  { id: '2', name: 'purpose', displayName: 'Цель', type: 'select', config: { options: [{ value: 'sales', label: 'Продажи' }] } },
].map(column => ({ ...column, tableId: '1708', isRequired: false, isReadonly: false, width: 150, isVisible: true, orderIndex: 0 })) as ColumnModel[];

it.each([
  ['ru', 'Перейти к таблице', 'Прикрепить к сообщению'],
  ['en', 'Go to table', 'Attach to message'],
])('localizes row actions in %s, uses option labels and omits separate Edit links', (language, link, attach) => {
  localStorage.setItem('god-crm-language', language);
  render(<MemoryRouter><LanguageProvider><CardDetailModal isOpen onClose={vi.fn()} tableId={1708}
    card={{ id: '42', data: { title: 'Card', summary: 'Context', purpose: 'sales' } }} columns={columns}
    onAttachToMessage={vi.fn()} /></LanguageProvider></MemoryRouter>);
  expect(screen.getByRole('link', { name: link })).toHaveAttribute('href', '/tables/1708');
  expect(screen.getByRole('button', { name: attach })).toBeInTheDocument();
  expect(screen.getByText('Продажи')).toBeInTheDocument();
  expect(screen.queryByText('Редактировать')).not.toBeInTheDocument();
  expect(screen.queryByText('Edit')).not.toBeInTheDocument();
});
