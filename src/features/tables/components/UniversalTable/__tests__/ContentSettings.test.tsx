import { expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ColumnSettingsDrawer } from '../ColumnSettingsDrawer';
import { createMockColumn, renderWithProviders, openTab, TABS } from './columnSettingsTestUtils';
import { getColumnTypeOptions } from '@/shared/types';

vi.mock('@/features/projects/hooks/useProjectTables', () => ({ useProjectTables: () => ({ tables: [], isLoading: false }) }));

it('offers content while retaining legacy image and audio types', () => {
  expect(getColumnTypeOptions('en').map(option => option.value)).toEqual(expect.arrayContaining(['content', 'image', 'audio']));
});

it('changes only the content presentation mode, preserving legacy and unrelated config', async () => {
  const config = { content: { version: 1 as const, mode: 'gallery' as const }, image: { displayMode: 'grid', rowHeight: 72 }, file: { prefix: '/media/' }, audio: { prefix: '/audio/' } };
  const save = vi.fn();
  renderWithProviders(<ColumnSettingsDrawer column={createMockColumn({ type: 'content', config })} open onOpenChange={vi.fn()} onSave={save} />);
  await openTab(TABS.TYPE);
  expect(screen.queryByRole('combobox', { name: /Who can see files|Кто может видеть файлы/ })).toBeNull();
  await userEvent.click(screen.getByRole('combobox', { name: /Content mode|Режим контента/ }));
  await userEvent.click(screen.getByRole('option', { name: /^(Audio|Аудио)$/ }));
  await userEvent.click(screen.getByRole('button', { name: /^(Save|Сохранить)$/ }));
  expect(save).toHaveBeenCalledWith('col-1', expect.objectContaining({ type: 'content', config: expect.objectContaining({ ...config, content: { version: 1, mode: 'audio' } }) }));
});
