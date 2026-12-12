import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import type { DocumentCreateResponse } from '../../../../../types/documents.types';

const ctx = vi.hoisted(() => ({
  showCreateDocumentModal: true,
  createDocument: vi.fn<() => Promise<DocumentCreateResponse>>(),
  setShowCreateDocumentModal: vi.fn(),
  setSelectedDocumentId: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('../../DocumentsContext', () => ({ useDocumentsContext: () => ctx }));
vi.mock('@/shared/utils/apiClient', () => ({
  apiClient: { get: vi.fn(async () => ({ success: true, data: { rows: [] } })) },
}));

import { CreateDocumentModal } from '../CreateDocumentModal';

function renderModal() {
  return render(<LanguageProvider><CreateDocumentModal /></LanguageProvider>);
}

describe('CreateDocumentModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ctx.createDocument.mockReset();
    ctx.showCreateDocumentModal = true;
    localStorage.setItem('god-crm-language', 'en');
  });

  it('announces a rejected creation, preserves input, and allows a successful retry', async () => {
    ctx.createDocument.mockRejectedValueOnce(new Error('registry_table_id does not resolve to a documents registry'));
    renderModal();
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'New doc' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Keep my description' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('registry_table_id does not resolve to a documents registry');
    expect(screen.getByLabelText('Name *')).toHaveValue('New doc');
    expect(screen.getByLabelText('Description')).toHaveValue('Keep my description');
    expect(ctx.setShowCreateDocumentModal).not.toHaveBeenCalled();
    expect(ctx.setSelectedDocumentId).not.toHaveBeenCalled();
    expect(ctx.refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();

    ctx.createDocument.mockResolvedValueOnce({
      success: true,
      data: { document_id: 43, table_id: 901, slug: 'new-doc', name: 'New doc' },
      timestamp: '2026-12-04T00:00:00Z',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(ctx.setSelectedDocumentId).toHaveBeenCalledWith(43));
    expect(ctx.createDocument).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'New doc', description: 'Keep my description' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(ctx.setShowCreateDocumentModal).toHaveBeenCalledWith(false);
    expect(ctx.refresh).toHaveBeenCalledOnce();
  });

  it('shows a localized fallback for a rejection without a message and clears it on reopen', async () => {
    localStorage.setItem('god-crm-language', 'ru');
    ctx.createDocument.mockRejectedValueOnce(null);
    const view = renderModal();
    fireEvent.change(screen.getByRole('textbox', { name: /Название/ }), { target: { value: 'Документ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ошибка создания документа');
    ctx.showCreateDocumentModal = false;
    view.rerender(<LanguageProvider><CreateDocumentModal /></LanguageProvider>);
    ctx.showCreateDocumentModal = true;
    view.rerender(<LanguageProvider><CreateDocumentModal /></LanguageProvider>);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Название/ })).toHaveValue('');
  });

  it('reports an unsuccessful response without closing the form', async () => {
    ctx.createDocument.mockResolvedValueOnce({
      success: false,
      data: { document_id: 0, table_id: 0, slug: '', name: '' },
      timestamp: '2026-12-04T00:00:00Z',
    });
    renderModal();
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'New doc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to create document');
    expect(ctx.setShowCreateDocumentModal).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
  });

  it('selects the document ID returned by the creation API', async () => {
    localStorage.setItem('god-crm-language', 'ru');
    ctx.createDocument.mockResolvedValue({
      success: true,
      data: { document_id: 42, table_id: 900, slug: 'new-doc', name: 'New doc' },
      timestamp: '2026-09-15T00:00:00Z',
    });
    renderModal();
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'New doc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(ctx.setSelectedDocumentId).toHaveBeenCalledWith(42));
    expect(ctx.setShowCreateDocumentModal).toHaveBeenCalledWith(false);
    expect(ctx.refresh).toHaveBeenCalledOnce();
  });

  it('renders all form copy in English', () => {
    localStorage.setItem('god-crm-language', 'en');
    renderModal();
    expect(screen.getByText('New document')).toBeInTheDocument();
    expect(screen.getByLabelText('Name *')).toHaveAttribute('placeholder', 'Document name');
    expect(screen.getByLabelText('Description')).toHaveAttribute('placeholder', 'Short document description');
    expect(screen.getByLabelText('Category')).toHaveAttribute('placeholder', 'For example: ADR, Spec, Guide');
    expect(screen.getByLabelText('Project (optional)')).toHaveDisplayValue('No project');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeInTheDocument();
  });
});
