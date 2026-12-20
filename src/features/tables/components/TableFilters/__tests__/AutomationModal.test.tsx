import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AutomationModal } from '../AutomationModal';

const create = vi.fn();
vi.mock('@/features/automations/api/automationsApi', () => ({
  automationsApi: { getConnectorActions: async () => [
    { id: 18, display_name: 'Магазин', actions: [{ provider: 'yandex_webmaster', ru: 'Вебмастер', en: 'Webmaster' }] },
  ], create: (...args: unknown[]) => create(...args) },
}));

describe('TableFilters AutomationModal', () => {
  beforeEach(() => {
    create.mockReset();
    create.mockResolvedValue({ id: '1' });
    vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  it('offers only triggers the engine executes for a field change (row_update, not column_change)', () => {
    render(<AutomationModal open onOpenChange={vi.fn()} tableId="101024" />);
    const select = screen.getByLabelText('Триггер (когда запускать)') as HTMLSelectElement;
    const values = Array.from(select.options).map(o => o.value);
    expect(values).not.toContain('column_change');
    expect(values).toContain('row_update');
    expect(select.value).toBe('row_update');
  });

  it('creates a row_update automation carrying the watched column key', async () => {
    render(<AutomationModal open onOpenChange={vi.fn()} tableId="101024" />);
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Статус → webhook' } });
    fireEvent.change(screen.getByLabelText('Отслеживаемое поле (ключ колонки)'), { target: { value: 'status' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      table_id: 101024,
      trigger_type: 'row_update',
      trigger_config: { watch_field: 'status' },
    });
  });

  it('creates a scheduled Yandex Webmaster sync from table filters', async () => {
    render(<AutomationModal open onOpenChange={vi.fn()} tableId="101024" />);
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Статистика Вебмастера' } });
    fireEvent.change(screen.getByLabelText('Действие (что делать)'), { target: { value: 'marketing_sync' } });
    await screen.findByRole('option', { name: /Магазин/ });
    fireEvent.change(screen.getByLabelText('Коннектор'), { target: { value: '18' } });
    fireEvent.change(screen.getByLabelText('Действие коннектора'), { target: { value: 'yandex_webmaster' } });
    fireEvent.change(screen.getByLabelText('Host ID Вебмастера'), { target: { value: 'https:sixtynine.ru:443' } });
    fireEvent.change(screen.getByLabelText('Адрес сайта'), { target: { value: 'https://sixtynine.ru' } });
    fireEvent.change(screen.getByLabelText('Таблица дневной истории (ID)'), { target: { value: '101503' } });
    fireEvent.change(screen.getByLabelText('Таблица журнала синхронизации (ID)'), { target: { value: '101507' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      table_id: 101024,
      trigger_type: 'schedule',
      trigger_config: { cron: '0 9 * * *', timezone: 'Europe/Moscow' },
      action_type: 'marketing_sync',
      action_config: {
        connector_id: 18,
        provider: 'yandex_webmaster',
        host_id: 'https:sixtynine.ru:443',
        property_url: 'https://sixtynine.ru',
        target_table_id: 101024,
        history_table_id: 101503,
        sync_log_table_id: 101507,
      },
    });
  });
});
