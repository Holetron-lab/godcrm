import { useLanguage } from '@/shared/i18n/LanguageContext';
import { ShoppingCart } from 'lucide-react';
import { registerWidgetPreset } from '@/features/widgets/registry/presetRegistryStore';
import { useCurrentSpace } from '@/features/spaces/store/spacesStore';
import type { PresetWidgetProps, Widget } from '@/features/widgets/types/widget.types';
import { PurchaseOrdersPage } from './PurchaseOrdersPage';

function PurchaseOrdersWidget({ widget }: PresetWidgetProps) {
  const { t } = useLanguage();
  const currentSpace = useCurrentSpace();
  const spaceId = (widget as Widget & { space_id?: number | null }).space_id ?? currentSpace?.id;
  if (!spaceId) return <p className="p-4 text-sm">{t('purchaseOrders.selectSpace')}</p>;
  return <PurchaseOrdersPage spaceId={spaceId} />;
}

registerWidgetPreset('purchase_orders', { component: PurchaseOrdersWidget, icon: ShoppingCart });
