import { apiClient } from '@/shared/utils/apiClient';

export interface PurchaseOrderSettings {
  brand_id: number;
  days: number;
  source_email: string | null;
}

export interface PurchaseOrderRun {
  id: number | string;
  brand_id: number;
  brand_name: string;
  days: number;
  status: 'idle' | 'calculating' | 'ready' | 'error';
  item_count: number;
  failure_count: number;
  failures: Array<{ product_id: number; item_id: number | string; url: string; error: string }>;
  error_message?: string | null;
  updated_at?: string;
}

export interface PurchaseOrderItem {
  id: number | string;
  instance_id: number | string;
  product_id: number | string;
  name: string;
  category: string;
  articul: string;
  sizes: string;
  colors: string;
  image_url: string;
  price: number | string;
  min_order: number;
  in_stock: number;
  sells_days: number;
  qty: number;
  predict: number;
  raw_order: number | string;
  recommended_order: number;
  order_quantity: number | null;
  admin_url: string;
  done: boolean;
  order_reason: string;
}

export interface PurchaseOrderState {
  settings: PurchaseOrderSettings;
  source_configured: boolean;
  run: PurchaseOrderRun | null;
  items: PurchaseOrderItem[];
}

interface DataResponse<T> { data: T }

export async function getPurchaseOrderState(spaceId: number, brandId?: number): Promise<PurchaseOrderState> {
  const suffix = brandId ? `?brand_id=${brandId}` : '';
  const response = await apiClient.get<DataResponse<PurchaseOrderState>>(`/spaces/${spaceId}/purchase-orders/state${suffix}`);
  return response.data;
}

export async function savePurchaseOrderSource(spaceId: number, email: string, password: string) {
  const response = await apiClient.put<DataResponse<{ source_configured: boolean; source_email: string }>>(`/spaces/${spaceId}/purchase-orders/source`, { email, password });
  return response.data;
}

export async function calculatePurchaseOrder(spaceId: number, brandId: number, days: number) {
  const response = await apiClient.post<DataResponse<{ run: PurchaseOrderRun }>>(`/spaces/${spaceId}/purchase-orders/calculate`, { brand_id: brandId, days });
  return response.data.run;
}

export async function updatePurchaseOrderItem(spaceId: number, itemId: number | string, patch: { order_quantity?: number | null; done?: boolean }) {
  const response = await apiClient.patch<DataResponse<{ item: PurchaseOrderItem }>>(`/spaces/${spaceId}/purchase-orders/items/${itemId}`, patch);
  return response.data.item;
}
