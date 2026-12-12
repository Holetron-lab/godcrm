import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/tests/renderWithProviders';
import { filesApi } from '@/features/files/api/filesApi';
import { ContentCell } from '../ContentCell';
import { parseContentValue, safeContentUrl, type ContentItem } from '../contentValue';

const media: ContentItem[] = [
  { url: '/photo,a.png', kind: 'image', title: 'Photo' },
  { url: '/clip.mp4', kind: 'video', title: 'Clip', poster: '/poster.png' },
  { url: '/song.mp3', kind: 'audio', title: 'Song', performer: 'Artist' },
];
const scope = { tableId: 1708, rowId: '5', columnId: 'media' };
const render = (element: React.ReactElement) => renderWithProviders(element, { language: 'en' });
afterEach(() => vi.restoreAllMocks());

describe('content contract', () => {
  it('preserves order, metadata, duplicates and extra fields in canonical values', () => {
    const value = [...media, { ...media[0], order: -1, main: true }];
    expect(parseContentValue(value)).toBe(value);
    expect(parseContentValue(JSON.stringify(value))).toEqual(value);
    expect(parseContentValue(null)).toEqual([]);
  });
  it.each([[...media, { unknown: true }], [{ url: '/x', kind: 'pdf' }], 'legacy.mp3'])('does not drop unsupported entries: %j', value => {
    expect(parseContentValue(value)).toBeNull();
  });
  it.each(['javascript:alert(1)', 'data:text/html,test', 'java\nscript:alert(1)'])('rejects executable URL %s', value => {
    expect(safeContentUrl(value)).toBeUndefined();
  });
  it('renders mixed media in order and preserves commas in canonical image URLs', () => {
    render(<ContentCell value={media} config={{ image: { displayMode: 'grid' } }} readOnly />);
    expect(screen.getAllByRole('img')[0]).toHaveAttribute('src', '/photo,a.png');
    expect(screen.getByRole('button', { name: 'Play Clip' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Play Song' })).toBeVisible();
    expect(screen.getByText('Song — Artist')).toBeVisible();
  });
  it('keeps all attachments when switching to audio mode', () => {
    render(<ContentCell value={media} config={{ content: { version: 1, mode: 'audio' } }} readOnly />);
    expect(screen.getAllByRole('img')[0]).toHaveAttribute('src', '/photo,a.png');
    expect(screen.getByRole('button', { name: 'Play Clip' })).toBeVisible();
    expect(screen.getByText('Artist')).toBeVisible();
  });
  it('removes only the selected source item and writes null for the last item', async () => {
    const update = vi.fn();
    const { rerender } = render(<ContentCell {...scope} value={media} onUpdate={update} config={{ image: { displayMode: 'grid' } }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove Clip' }));
    expect(update).toHaveBeenLastCalledWith([media[0], media[2]]);
    rerender(<ContentCell {...scope} value={[media[2]]} onUpdate={update} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove Song' }));
    expect(update).toHaveBeenLastCalledWith(null);
  });
  it('keeps server URLs, MIME and existing metadata through scoped uploads', async () => {
    const upload = vi.spyOn(filesApi, 'upload').mockResolvedValue({ id: 'new', name: 'new.mp4', originalName: 'New clip', mimeType: 'video/mp4', size: 2, url: '/uploads/spaces/11/new.mp4' });
    const update = vi.fn();
    const { container } = render(<ContentCell {...scope} value={media} onUpdate={update} config={{ file: { prefix: '/external/' } }} />);
    const file = new File(['ok'], 'new.mp4', { type: 'video/mp4' });
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
    await waitFor(() => expect(update).toHaveBeenCalledWith([...media, { url: '/uploads/spaces/11/new.mp4', kind: 'video', title: 'New clip' }]));
    expect(upload).toHaveBeenCalledWith([file], expect.objectContaining({ ...scope, visibility: 'private' }));
  });
  it('reports upload and save failures without discarding the value', async () => {
    vi.spyOn(filesApi, 'upload').mockRejectedValue(new Error('offline'));
    const update = vi.fn().mockRejectedValue(new Error('save failed'));
    const { container } = render(<ContentCell {...scope} value={media} onUpdate={update} />);
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'x.png', { type: 'image/png' })] } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Upload failed'));
    expect(update).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Remove Photo' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not save'));
    expect(screen.getByText('Attachments: 3')).toBeVisible();
  });
  it('disables writes for readonly, missing scope and formula-driven content', () => {
    const update = vi.fn();
    const { rerender } = render(<ContentCell {...scope} value={media} onUpdate={update} readOnly />);
    expect(screen.queryByRole('button', { name: 'Add media' })).toBeNull();
    rerender(<ContentCell value={media} onUpdate={update} />);
    expect(screen.queryByRole('button', { name: 'Add media' })).toBeNull();
    rerender(<ContentCell {...scope} value={media} onUpdate={update} config={{ file: { formula: '{{media}}' } }} rowData={{ media: JSON.stringify(media) }} />);
    expect(screen.queryByRole('button', { name: 'Add media' })).toBeNull();
  });
  it('renders raw and empty values without fake files', () => {
    const { rerender } = render(<ContentCell value={media} rawMode />);
    expect(screen.getByText(JSON.stringify(media))).toBeVisible();
    rerender(<ContentCell value={null} readOnly />);
    expect(screen.getByText('—')).toBeVisible();
  });
});
