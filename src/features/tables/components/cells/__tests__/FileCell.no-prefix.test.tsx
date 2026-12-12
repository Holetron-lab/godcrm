import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/tests/renderWithProviders';
import { filesApi } from '@/features/files/api/filesApi';
import { FileCell } from '../FileCell';

it('uploads and reopens files with the reported filename/no-prefix column configuration', async () => {
  const url = '/uploads/spaces/11/report.pdf';
  vi.spyOn(filesApi, 'upload').mockResolvedValue({ id: 'report', name: 'report.pdf', originalName: 'report.pdf', mimeType: 'application/pdf', size: 2, url });
  const update = vi.fn();
  const props = { tableId: 101516, rowId: '282906', columnId: '64483', config: { file: { saveFormat: 'filename' as const } }, onUpdate: update };
  const { rerender } = renderWithProviders(<FileCell {...props} value="" />);
  fireEvent.drop(screen.getByRole('button', { name: 'Click or drop files' }), { dataTransfer: { files: [new File(['ok'], 'report.pdf', { type: 'application/pdf' })] } });
  await waitFor(() => expect(update).toHaveBeenCalledWith(url));
  rerender(<FileCell {...props} value={url} readOnly />);
  expect(screen.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute('href', url);
  expect(screen.queryByRole('button', { name: 'Remove file' })).toBeNull();
  vi.restoreAllMocks();
});
