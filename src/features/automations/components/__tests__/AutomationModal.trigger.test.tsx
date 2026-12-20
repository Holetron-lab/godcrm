import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AutomationModal } from '../AutomationModal';

// The engine (backend/services/AutomationTriggerService.js) executes only
// row_create, row_update and schedule. `column_change` was offered first in
// the UI but never fired — chat 3660, 2026-10-20.

vi.mock('@/features/projects/hooks/useProjectTables', () => ({
  useProjectTables: () => ({ data: [], isLoading: false }),
}));
vi.mock('@/features/spaces/hooks/useSpacesQuery', () => ({
  useSpacesQuery: () => ({ data: [], isLoading: false }),
}));
vi.mock('@/features/projects/store/projectStore', () => ({
  useProjectStore: (selector: (s: { projects: unknown[] }) => unknown) => selector({ projects: [] }),
}));

vi.mock('@/features/automations/api/automationsApi', () => ({
  automationsApi: { getConnectorActions: async () => [
    { id: 18, display_name: 'Магазин', actions: [
      { provider: 'yandex_webmaster', ru: 'Вебмастер', en: 'Webmaster' },
      { provider: 'yandex_metrika', ru: 'Метрика', en: 'Metrika' },
    ] },
    { id: 27, display_name: 'Студия', actions: [{ provider: 'yandex_metrika', ru: 'Метрика', en: 'Metrika' }] },
  ] },
}));

const renderModal = (onSave = vi.fn()) => {
  render(<AutomationModal tableId="101024" onClose={vi.fn()} onSave={onSave} language="ru" />);
  return { onSave };
};

describe('AutomationModal trigger choices', () => {
  it('does not offer the dead column_change trigger and defaults to row_update', () => {
    renderModal();
    const select = screen.getByLabelText('Триггер (когда запускать)') as HTMLSelectElement;
    const values = Array.from(select.options).map(o => o.value);
    expect(values).not.toContain('column_change');
    expect(select.value).toBe('row_update');
    // The watched-field input belongs to row_update and is visible straight away.
    expect(screen.getByLabelText('Отслеживаемое поле (ключ колонки)')).toBeInTheDocument();
  });

  it('saves a new automation as row_update with the watched field', () => {
    const { onSave } = renderModal();
    fireEvent.change(screen.getByPlaceholderText(/Отправить в n8n|Например/), { target: { value: 'Статус → цвет' } });
    fireEvent.change(screen.getByLabelText('Отслеживаемое поле (ключ колонки)'), { target: { value: 'status' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      triggerType: 'row_update',
      triggerConfig: { watch_field: 'status' },
    });
  });

  it('configures Yandex Webmaster as a scheduled marketing sync', async () => {
    const { onSave } = renderModal();
    fireEvent.change(screen.getByPlaceholderText(/Отправить в n8n|Например/), { target: { value: 'Статистика Вебмастера' } });
    fireEvent.change(screen.getByLabelText('Действие (что делать)'), { target: { value: 'marketing_sync' } });
    expect((screen.getByLabelText('Триггер (когда запускать)') as HTMLSelectElement).value).toBe('schedule');
    await screen.findByRole('option', { name: /Магазин/ });
    fireEvent.change(screen.getByLabelText('Коннектор'), { target: { value: '18' } });
    fireEvent.change(screen.getByLabelText('Действие коннектора'), { target: { value: 'yandex_webmaster' } });
    fireEvent.change(screen.getByLabelText('Host ID Вебмастера'), { target: { value: 'https:sixtynine.ru:443' } });
    fireEvent.change(screen.getByLabelText('Адрес сайта'), { target: { value: 'https://sixtynine.ru' } });
    fireEvent.change(screen.getByLabelText('Таблица дневной истории (ID)'), { target: { value: '101503' } });
    fireEvent.change(screen.getByLabelText('Таблица журнала синхронизации (ID)'), { target: { value: '101507' } });
    fireEvent.change(screen.getByLabelText('Очередь проверки (необязательно)'), { target: { value: '1 · Первый замер' } });
    fireEvent.change(screen.getByLabelText('Расписание (Cron)'), { target: { value: '0 8 * * *' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      triggerType: 'schedule',
      triggerConfig: { cron: '0 8 * * *', timezone: 'Europe/Moscow' },
      actionType: 'marketing_sync',
      actionConfig: expect.objectContaining({
        connector_id: 18,
        provider: 'yandex_webmaster',
        host_id: 'https:sixtynine.ru:443',
        property_url: 'https://sixtynine.ru',
        target_table_id: 101024,
        history_table_id: 101503,
        sync_log_table_id: 101507,
        check_wave: '1 · Первый замер',
        region_ids: [225],
        device_type_indicator: 'ALL',
        search_location: 'WEB_LOCATION',
      }),
    }));
  });
});

it('clears incompatible fields when changing to another connector', async () => {
  renderModal();
  fireEvent.change(screen.getByLabelText('Действие (что делать)'), { target: { value: 'marketing_sync' } });
  await screen.findByRole('option', { name: /Магазин/ });
  fireEvent.change(screen.getByLabelText('Коннектор'), { target: { value: '18' } });
  fireEvent.change(screen.getByLabelText('Действие коннектора'), { target: { value: 'yandex_webmaster' } });
  fireEvent.change(screen.getByLabelText('Host ID Вебмастера'), { target: { value: 'old' } });
  fireEvent.change(screen.getByLabelText('Коннектор'), { target: { value: '27' } });
  expect(screen.queryByRole('option', { name: 'Вебмастер' })).toBeNull();
  expect(screen.queryByLabelText('Host ID Вебмастера')).toBeNull();
  fireEvent.change(screen.getByLabelText('Действие коннектора'), { target: { value: 'yandex_metrika' } });
  expect(screen.getByLabelText('ID счётчика')).toBeInTheDocument();
});
