import { useState } from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { Avatar } from '@/shared/components/ui/Avatar';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import { useIsPublicReadOnly } from '@/features/public/PublicViewContext';
import { useTableUsers, type UserFieldConfig, type UserOption } from '../hooks/useTableUsers';

export function UserIdentity({ user }: { user: UserOption }) {
  const agent = user.user_type === 'agent' || Boolean(user.managed_by_agent_row_id);
  return <span className="inline-flex min-w-0 items-center gap-2">
    <span aria-hidden="true" className="inline-flex shrink-0 rounded-full border-2" style={{ borderColor: agent ? user.agent_color || user.color || 'var(--border-primary)' : 'transparent' }}>
      <Avatar size={24} name={user.name} url={agent ? null : user.avatar_url || user.avatar}
        emoji={agent ? user.agent_icon || '🤖' : null} color={user.agent_color || user.color} />
    </span>
    <span className="truncate">{user.name}</span>
  </span>;
}

export function UserCell({ value, tableId, config, rawMode = false }: { value: unknown; tableId?: string | number; config?: UserFieldConfig; rawMode?: boolean }) {
  const publicReadOnly = useIsPublicReadOnly();
  const canResolve = !rawMode && !publicReadOnly;
  const users = useTableUsers(canResolve && value != null && value !== '', tableId, config);
  const ids = Array.isArray(value) ? value : value == null || value === '' ? [] : [value];
  if (!canResolve) return <span>{typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '—')}</span>;
  return <span className="inline-flex max-w-full flex-wrap gap-1" aria-busy={users.isLoading || undefined}>
    {ids.length ? ids.map((id, index) => {
      const user = users.data?.find(candidate => String(candidate.id) === String(id));
      return user ? <UserIdentity key={index} user={user} /> : <span key={index}>#{String(id)}</span>;
    }) : '—'}
  </span>;
}

interface UserSelectProps {
  id?: string;
  tableId?: string | number;
  config?: UserFieldConfig;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  onCancel?: () => void;
}

export function UserSelect({ id, tableId, config, label, value, onChange, disabled, required, onCancel }: UserSelectProps) {
  const { t } = useLanguage();
  const publicReadOnly = useIsPublicReadOnly();
  const query = useTableUsers(!publicReadOnly, tableId, config);
  const users = publicReadOnly ? [] : query.data || [];
  const [open, setOpen] = useState(Boolean(onCancel));
  const selected = users.find(user => String(user.id) === value);
  const emptyLabel = t('users.field.empty');
  const status = query.isLoading ? t('users.field.loading')
    : query.isError || query.isPending ? t('users.field.error')
      : users.length === 0 ? t('users.field.noUsers') : '';
  const unavailable = disabled || publicReadOnly || query.isPending || query.isError;
  return <div className="w-full min-w-0">
    <Select.Root value={value || '__none__'} open={open && !unavailable}
      onOpenChange={next => { setOpen(next); if (!next) onCancel?.(); }}
      onValueChange={next => { onChange(next === '__none__' ? '' : next); }} disabled={unavailable}>
      <Select.Trigger id={id} aria-label={label} aria-required={required || undefined} aria-busy={query.isLoading || undefined}
        className="inline-flex w-full items-center justify-between gap-2 rounded-md border border-[var(--border-primary)] bg-[var(--bg-primary)] px-3 py-1.5 text-sm text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary-500)] disabled:opacity-50">
        <Select.Value>{selected ? <UserIdentity user={selected} /> : value ? `#${value}` : emptyLabel}</Select.Value>
        <Select.Icon><ChevronDown size={16} aria-hidden="true" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content position="popper" sideOffset={4} aria-label={label}
          onKeyDown={event => event.stopPropagation()}
          className="z-[99999] max-h-[min(320px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-16px)] overflow-hidden rounded-md border border-[var(--border-primary)] bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-lg">
          <Select.Viewport className="p-1">
            {!required && <Select.Item value="__none__" className="cursor-pointer rounded px-3 py-2 text-sm outline-none data-[highlighted]:bg-[var(--bg-secondary)]"><Select.ItemText>{emptyLabel}</Select.ItemText></Select.Item>}
            {users.map(user => <Select.Item key={user.id} value={String(user.id)} textValue={user.name} aria-label={user.name}
              className="flex cursor-pointer items-center justify-between gap-3 rounded px-3 py-2 text-sm outline-none data-[highlighted]:bg-[var(--bg-secondary)]">
              <Select.ItemText><UserIdentity user={user} /></Select.ItemText>
              <Select.ItemIndicator><Check size={16} aria-hidden="true" /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
    {!publicReadOnly && status && <p role={query.isError ? 'alert' : 'status'} className="mt-1 text-xs text-[var(--text-secondary)]">
      {status}{query.isError && <button type="button" className="ml-2 underline" onClick={() => void query.refetch()}>{t('users.field.retry')}</button>}
    </p>}
  </div>;
}
