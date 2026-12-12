import React, { useEffect } from 'react';
import { Select } from '@/shared/components/ui';
import { ColumnSettingsProps } from './types';
import { useLanguage } from '@/shared/i18n/LanguageContext';

import { useTableUsers } from '@/features/users/hooks/useTableUsers';

type PersonDisplayFormat = 'name' | 'avatar' | 'avatarName' | 'email' | 'card';

const displayFormats: Array<{ value: PersonDisplayFormat; icon: string }> = [
  { value: 'name', icon: '👤' },
  { value: 'avatar', icon: '🔵' },
  { value: 'avatarName', icon: '👤' },
  { value: 'email', icon: '📧' },
  { value: 'card', icon: '🪪' },
];

/**
 * Компонент настроек для колонок типа person
 */
export const PersonColumnSettings: React.FC<ColumnSettingsProps> = ({
  draft,
  setDraft,
}) => {
  const { t } = useLanguage();
  const personConfig = draft.config?.person || {};

  const hasRelationTable = Boolean(draft.config?.relation?.enabled && draft.config.relation.tableId);
  const source = personConfig.source === 'space' ? 'space'
    : hasRelationTable ? 'table' : personConfig.source || 'system';
  const needsTable = source === 'table' && !draft.config?.relation?.tableId && !personConfig.usersTableId;
  const userSource = useTableUsers(source === 'space', draft.tableId, { person: { source: 'space' } });
  useEffect(() => {
    if (source !== 'space' || !userSource.relation) return;
    setDraft(prev => prev.id === draft.id && prev.tableId === draft.tableId
      && prev.config?.person?.source === 'space' && !prev.config?.relation?.tableId
      ? { ...prev, config: { ...prev.config, relation: userSource.relation } } : prev);
  }, [source, userSource.relation, draft.id, draft.tableId, setDraft]);

  const updateConfig = (updates: Partial<typeof personConfig>) => {
    setDraft(prev => ({
      ...prev,
      config: {
        ...prev.config,
        person: { ...personConfig, ...updates }
      }
    }));
  };

  return (
    <div className="space-y-4">
      <h4 className="font-medium text-[var(--text-primary)] flex items-center gap-2">
        👤 {t('users.settings.title')}
      </h4>

      <div className="p-3 bg-primary-50 dark:bg-primary-900 rounded-lg text-sm border border-primary-200 dark:border-primary-800">
        <p className="text-primary-600 dark:text-primary-300">
          💡 {t('users.settings.hint')}
        </p>
      </div>

      {/* Источник данных */}
      <Select
        label={t('users.settings.source')}
        value={source}
        onChange={(value) => {
          if (value !== 'system' && value !== 'space' && value !== 'table' && value !== 'manual') return;
          setDraft(prev => ({ ...prev, config: { ...prev.config,
            person: { ...prev.config?.person, source: value },
            relation: value === 'system' || value === 'space' ? undefined : prev.config?.relation,
          } }));
        }}
        options={[
          { value: 'system', label: t('users.settings.sources.system') },
          { value: 'space', label: t('users.settings.sources.space') },
          { value: 'table', label: t('users.settings.sources.table') },
          { value: 'manual', label: t('users.settings.sources.manual') },
        ]}
      />

      {(source === 'table' || source === 'space') && (
        <p role={needsTable || (source === 'space' && userSource.isError) ? 'alert' : 'status'} className="text-sm text-[var(--text-secondary)]">
          {needsTable ? t('users.settings.selectTableWarning')
            : source === 'space' && (userSource.isPending || userSource.isError)
            ? t(userSource.isLoading ? 'users.field.loading' : 'users.field.error')
            : t('users.settings.relationHint')}
          {source === 'space' && userSource.isError && <button type="button" className="ml-2 underline"
            onClick={() => void userSource.refetch()}>{t('users.field.retry')}</button>}
        </p>
      )}

      {/* Display format */}
      <fieldset className="min-w-0">
        <legend className="block text-sm font-medium text-[var(--text-primary)] mb-2">
          {t('users.settings.displayFormat')}
        </legend>
        <div className="grid grid-cols-2 gap-2">
          {displayFormats.map(format => (
            <button aria-pressed={(personConfig.displayFormat || 'avatarName') === format.value}
              key={format.value}
              type="button"
              onClick={() => updateConfig({ displayFormat: format.value })}
              className={`p-3 rounded-lg border text-left transition-all ${
                (personConfig.displayFormat || 'avatarName') === format.value
                  ? 'border-primary-500 bg-primary-50 text-primary-600 dark:text-primary-400'
                  : 'border-[var(--border-secondary)] hover:border-[var(--border-primary)]'
              }`}
            >
              <div className="flex items-center gap-2 mb-1">
                <span>{format.icon}</span>
                <span className="font-medium text-sm">{t(`users.settings.formats.${format.value}.label`)}</span>
              </div>
              <div className="text-xs text-[var(--text-tertiary)]">{t(`users.settings.formats.${format.value}.description`)}</div>
            </button>
          ))}
        </div>
      </fieldset>

      {/* Дополнительные опции */}
      <fieldset className="min-w-0 space-y-2">
        <legend className="block text-sm font-medium text-[var(--text-primary)]">
          {t('users.settings.options')}
        </legend>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={personConfig.showOnlineStatus === true}
            onChange={(e) => updateConfig({ showOnlineStatus: e.target.checked })}
            className="rounded border-[var(--border-primary)]"
          />
          <span className="text-sm text-[var(--text-secondary)]">{t('users.settings.showOnlineStatus')}</span>
        </label>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={personConfig.clickToProfile !== false}
            onChange={(e) => updateConfig({ clickToProfile: e.target.checked })}
            className="rounded border-[var(--border-primary)]"
          />
          <span className="text-sm text-[var(--text-secondary)]">{t('users.settings.clickToProfile')}</span>
        </label>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={personConfig.allowMultiple === true}
            onChange={(e) => updateConfig({ allowMultiple: e.target.checked })}
            className="rounded border-[var(--border-primary)]"
          />
          <span className="text-sm text-[var(--text-secondary)]">{t('users.settings.allowMultiple')}</span>
        </label>
      </fieldset>

      {/* Превью */}
      <div className="p-3 bg-[var(--bg-tertiary)] rounded-lg border border-[var(--border-secondary)]">
        <p className="text-xs text-[var(--text-tertiary)] mb-2">{t('users.settings.preview')}</p>
        <div className="flex items-center gap-2">
          {(personConfig.displayFormat === 'avatar' || personConfig.displayFormat === 'avatarName' || personConfig.displayFormat === 'card') && (
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-primary-400 to-purple-500 flex items-center justify-center text-white text-sm font-medium">
              {t('users.settings.exampleInitials')}
            </div>
          )}
          {personConfig.displayFormat !== 'avatar' && (
            <div>
              <div className="text-sm text-[var(--text-primary)] font-medium flex items-center gap-1">
                {t('users.settings.exampleName')}
                {personConfig.showOnlineStatus && (
                  <span className="w-2 h-2 rounded-full bg-green-500" />
                )}
              </div>
              {(personConfig.displayFormat === 'email' || personConfig.displayFormat === 'card') && (
                <div className="text-xs text-[var(--text-tertiary)]">ivan@example.com</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
