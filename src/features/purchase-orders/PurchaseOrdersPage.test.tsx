import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/tests/renderWithProviders';
import { PurchaseOrdersPage } from './PurchaseOrdersPage';
import { calculatePurchaseOrder, getPurchaseOrderState, savePurchaseOrderSource, updatePurchaseOrderItem } from './api';
import type { PurchaseOrderState } from './api';

vi.mock('./api', () => ({
  calculatePurchaseOrder: vi.fn(),
  getPurchaseOrderState: vi.fn(),
  savePurchaseOrderSource: vi.fn(),
  updatePurchaseOrderItem: vi.fn(),
}));
vi.mock('@/shared/hooks/useToast', () => ({ showToast: vi.fn() }));

const item = {
  id: 11,
  instance_id: 101,
  product_id: 1,
  name: 'Кольцо',
  category: 'Rings',
  articul: 'PR-M',
  sizes: 'M',
  colors: 'Gold',
  image_url: 'https://sixtynine.ru/image.jpg',
  price: 120,
  min_order: 2,
  in_stock: 1,
  sells_days: 30,
  qty: 5,
  predict: 12,
  raw_order: 4,
  recommended_order: 4,
  order_quantity: null,
  admin_url: 'https://admin.sixtynine.ru/products/edit/1',
  done: false,
  order_reason: 'По прогнозу',
};

function state(overrides: Partial<PurchaseOrderState> = {}): PurchaseOrderState {
  return {
    settings: { brand_id: 27, days: 30, source_email: 'admin@example.com' },
    source_configured: true,
    run: { id: 1, brand_id: 27, brand_name: 'Holetron', days: 30, status: 'ready', item_count: 1, failure_count: 0, failures: [], updated_at: '2026-12-09T10:00:00Z' },
    items: [item],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getPurchaseOrderState).mockResolvedValue(state());
  vi.mocked(updatePurchaseOrderItem).mockImplementation(async (_space, _item, patch) => ({ ...item, ...patch }));
  vi.mocked(calculatePurchaseOrder).mockResolvedValue({ ...state().run!, status: 'calculating' });
  vi.mocked(savePurchaseOrderSource).mockResolvedValue({ source_configured: true, source_email: 'admin@example.com' });
});

describe('purchase-order workspace', () => {
  it('shows the recommendation, reason, photo and Excel link', async () => {
    renderWithProviders(<PurchaseOrdersPage spaceId={7820} />);
    expect(await screen.findByText('PR-M')).toBeInTheDocument();
    expect(screen.getByText('По прогнозу')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'PR-M' })).toHaveAttribute('src', item.image_url);
    expect(screen.getByRole('spinbutton', { name: 'Заказываем для PR-M' })).toHaveValue(4);
    expect(screen.getByRole('link', { name: 'Скачать заказ (.xlsx)' })).toHaveAttribute('href', '/api/v3/spaces/7820/purchase-orders/export?brand_id=27');
  });

  it('autosaves the manual quantity and keeps it when filtering categories', async () => {
    renderWithProviders(<PurchaseOrdersPage spaceId={7820} />);
    const input = await screen.findByRole('spinbutton', { name: 'Заказываем для PR-M' });
    fireEvent.change(input, { target: { value: '9' } });
    await waitFor(() => expect(updatePurchaseOrderItem).toHaveBeenCalledWith(7820, 11, { order_quantity: 9 }), { timeout: 1500 });
    fireEvent.change(screen.getByLabelText('Категория'), { target: { value: 'Other' } });
    expect(screen.queryByText('PR-M')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Категория'), { target: { value: 'Rings' } });
    expect(screen.getByRole('spinbutton', { name: 'Заказываем для PR-M' })).toHaveValue(9);
  });

  it('saves done immediately and highlights the whole row', async () => {
    renderWithProviders(<PurchaseOrdersPage spaceId={7820} />);
    const checkbox = await screen.findByRole('checkbox', { name: 'Готово для PR-M' });
    fireEvent.click(checkbox);
    await waitFor(() => expect(updatePurchaseOrderItem).toHaveBeenCalledWith(7820, 11, { done: true }));
    expect(checkbox.closest('tr')).toHaveClass('bg-[#FFF2CC]');
  });

  it('remembers brand and period when starting calculation', async () => {
    renderWithProviders(<PurchaseOrdersPage spaceId={7820} />);
    await screen.findByText('PR-M');
    fireEvent.change(screen.getByLabelText('Бренд'), { target: { value: '14' } });
    fireEvent.change(await screen.findByLabelText('Период, дней'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Рассчитать' }));
    await waitFor(() => expect(calculatePurchaseOrder).toHaveBeenCalledWith(7820, 14, 45));
  });

  it('asks for source access once and never displays the saved password', async () => {
    vi.mocked(getPurchaseOrderState).mockResolvedValue(state({ source_configured: false }));
    renderWithProviders(<PurchaseOrdersPage spaceId={7820} />);
    fireEvent.change(await screen.findByLabelText('Email sixtynine.ru'), { target: { value: 'admin@example.com' } });
    fireEvent.change(screen.getByLabelText('Пароль sixtynine.ru'), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить подключение' }));
    await waitFor(() => expect(savePurchaseOrderSource).toHaveBeenCalledWith(7820, 'admin@example.com', 'secret'));
    expect(screen.getByLabelText('Пароль sixtynine.ru')).toHaveValue('');
  });
});

it('renders English labels and interpolated quantities with the English locale', async () => {
  renderWithProviders(<PurchaseOrdersPage spaceId={7820} />, { language: 'en' });
  expect(await screen.findByRole('heading', { name: 'sixtynine.ru purchases' })).toBeInTheDocument();
  expect(screen.getByRole('spinbutton', { name: 'Order quantity for PR-M' })).toHaveValue(4);
  expect(screen.getByRole('checkbox', { name: 'Done for PR-M' })).toBeInTheDocument();
  expect(screen.getByText('Calculation: Holetron, 30 days. Items in order: 1.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Download order (.xlsx)' })).toBeInTheDocument();
});

it('localizes the empty state in English', async () => {
  vi.mocked(getPurchaseOrderState).mockResolvedValue(state({ items: [], run: null }));
  renderWithProviders(<PurchaseOrdersPage spaceId={7820} />, { language: 'en' });
  expect(await screen.findByText('Click “Calculate” to get recommendations.')).toBeInTheDocument();
});
