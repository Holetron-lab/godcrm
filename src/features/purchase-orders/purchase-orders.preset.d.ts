import type {} from '@/features/widgets/types/widget.types';

declare module '@/features/widgets/types/widget.types' {
  interface ModulePresetRegistry {
    purchase_orders: true;
  }
}

export {};
