import { tableToolbar } from '@/shared/i18n/modules/tableToolbar';
import { useEffect, useId, useState } from 'react';
import { automationsApi, type ConnectorOptions } from '../api/automationsApi';

const inputClass = 'w-full bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-lg px-3 py-2 text-[var(--text-primary)] focus:outline-none focus:border-primary-500/50';
const labelClass = 'block text-sm text-[var(--text-secondary)] mb-1';

export const marketingSyncDefaults: Record<string, unknown> = {
  host_id: '',
  property_url: '',
  history_table_id: null,
  sync_log_table_id: null,
  check_wave: '',
  lookback_days: 14,
  timezone: 'Europe/Moscow',
  region_ids: [225],
  device_type_indicator: 'ALL',
  search_location: 'WEB_LOCATION',
  max_pages: 20,
  max_url_pages: 5,
};

export function createMarketingSyncConfig(config: Record<string, unknown> = {}) {
  return config.provider === 'yandex_webmaster' ? { ...marketingSyncDefaults, ...config } : config;
}

type Options = ConnectorOptions | 'loading' | 'error' | 'no-table';

export function useConnectorActions(tableId: number): Options {
  const [result, setResult] = useState<{ tableId: number; options: Options }>();
  useEffect(() => {
    if (!tableId) return;
    let ignore = false;
    automationsApi.getConnectorActions(tableId).then(
      options => { if (!ignore) setResult({ tableId, options }); },
      () => { if (!ignore) setResult({ tableId, options: 'error' }); },
    );
    return () => { ignore = true; };
  }, [tableId]);
  if (!tableId) return 'no-table';
  return result?.tableId === tableId ? result.options : 'loading';
}

export function isMarketingSyncConfigValid(config: Record<string, unknown>, connectors: Options) {
  if (!Array.isArray(connectors) || !connectors.find(c => c.id === config.connector_id)
    ?.actions.some(a => a.provider === config.provider)) return false;
  const validId = (id: unknown) => Number.isInteger(id) && Number(id) > 0;
  if (!validId(config.sync_log_table_id)) return false;
  if (config.provider === 'yandex_metrika') return /^\d+$/.test(String(config.counter_id));
  if (config.provider === 'yandex_direct') {
    return validId(config.campaigns_table_id) && validId(config.diagnostics_table_id)
      && (!config.account_login || /^[A-Za-z0-9._@-]{1,128}$/.test(String(config.account_login)));
  }
  if (config.provider !== 'yandex_webmaster') return false;
  return typeof config.host_id === 'string' && Boolean(config.host_id.trim())
    && typeof config.property_url === 'string' && /^https?:\/\//.test(config.property_url)
    && validId(config.history_table_id)
    && Array.isArray(config.region_ids) && config.region_ids.length > 0 && config.region_ids.length <= 20
    && Number.isInteger(config.lookback_days) && Number(config.lookback_days) >= 1 && Number(config.lookback_days) <= 14;
}

export function buildMarketingSyncConfig(config: Record<string, unknown>, targetTableId: number) {
  if (config.provider !== 'yandex_webmaster') return { ...config, target_table_id: targetTableId };
  const checkWave = typeof config.check_wave === 'string' ? config.check_wave.trim() : '';
  return {
    ...config,
    host_id: String(config.host_id).trim(),
    property_url: String(config.property_url).trim(),
    target_table_id: targetTableId,
    history_table_id: Number(config.history_table_id),
    sync_log_table_id: Number(config.sync_log_table_id),
    ...(checkWave ? { check_wave: checkWave } : { check_wave: undefined }),
  };
}

interface MarketingSyncFieldsProps {
  connectors: Options;
  config: Record<string, unknown>;
  onChange: (config: Record<string, unknown>) => void;
  language?: string;
}

export function MarketingSyncFields({ connectors, config, onChange, language = 'ru' }: MarketingSyncFieldsProps) {
  const fieldId = useId();
  const copy = tableToolbar[language === 'ru' ? 'ru' : 'en'].connectorAction;
  const update = (key: string, value: unknown) => onChange({ ...config, [key]: value });
  const regions = Array.isArray(config.region_ids) ? config.region_ids.join(',') : '225';

  if (connectors === 'no-table') return <p>{copy.selectTable}</p>;
  if (connectors === 'loading') return <p role="status">{copy.loading}</p>;
  if (connectors === 'error') return <p role="alert">{copy.error}</p>;
  if (!connectors.length) return <p role="status">{copy.empty}</p>;

  const selected = connectors.find(c => c.id === config.connector_id);
  const action = selected?.actions.find(a => a.provider === config.provider);
  const tableField = (key: string, label: string) => (
    <label className={labelClass}>{label}
      <input type="number" min="1" value={String(config[key] ?? '')} className={inputClass}
        onChange={e => update(key, Number(e.target.value))} />
    </label>
  );

  return (
    <div className="space-y-3 p-3 bg-[var(--bg-tertiary)] rounded-lg">
      <label className={labelClass}>{copy.connector}
        <select className={inputClass} value={selected?.id ?? ''} onChange={e => {
          const id = Number(e.target.value);
          const next = connectors.find(c => c.id === id);
          onChange(next?.actions.some(a => a.provider === config.provider)
            ? { ...config, connector_id: id } : { connector_id: id });
        }}>
          <option value="">{copy.chooseConnector}</option>
          {connectors.map(c => <option key={c.id} value={c.id}>
            {c.display_name}{c.account_label && ' · ' + c.account_label} #{c.id}
          </option>)}
        </select>
      </label>
      {Boolean(config.connector_id) && !selected && <p role="alert">{copy.missing}</p>}
      {selected && <label className={labelClass}>{copy.action}
        <select className={inputClass} value={action?.provider ?? ''} onChange={e =>
          onChange(createMarketingSyncConfig({ connector_id: selected.id, provider: e.target.value }))}>
          <option value="">{copy.chooseAction}</option>
          {selected.actions.map(a => <option key={a.provider} value={a.provider}>{language === 'ru' ? a.ru : a.en}</option>)}
        </select>
      </label>}
      {action && tableField('sync_log_table_id', copy.log)}
      {action?.provider === 'yandex_metrika' && (
        <label className={labelClass}>{copy.counter}
          <input className={inputClass} inputMode="numeric" value={String(config.counter_id ?? '')}
            onChange={e => update('counter_id', e.target.value.trim())} />
        </label>
      )}
      {action?.provider === 'yandex_direct' && <>
        <label className={labelClass}>{copy.login}
          <input className={inputClass} value={String(config.account_login ?? '')}
            onChange={e => update('account_login', e.target.value.trim() || undefined)} />
        </label>
        {tableField('campaigns_table_id', copy.campaigns)}
        {tableField('diagnostics_table_id', copy.diagnostics)}
      </>}
      {action?.provider === 'yandex_webmaster' && <>
        {tableField('history_table_id', copy.history)}
        <div>
          <label htmlFor={`${fieldId}-host`} className={labelClass}>{copy.host}</label>
          <input
            id={`${fieldId}-host`}
            type="text"
            value={String(config.host_id || '')}
            onChange={(e) => update('host_id', e.target.value)}
            className={inputClass}
            placeholder={copy.hostExample}
          />
        </div>
        <div>
          <label htmlFor={`${fieldId}-property`} className={labelClass}>{copy.site}</label>
          <input
            id={`${fieldId}-property`}
            type="url"
            value={String(config.property_url || '')}
            onChange={(e) => update('property_url', e.target.value)}
            className={inputClass}
            placeholder={copy.urlExample}
          />
        </div>
        <div>
          <label htmlFor={`${fieldId}-wave`} className={labelClass}>{copy.wave}</label>
          <input
            id={`${fieldId}-wave`}
            type="text"
            value={String(config.check_wave || '')}
            onChange={(e) => update('check_wave', e.target.value)}
            className={inputClass}
            placeholder={copy.waveHint}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${fieldId}-regions`} className={labelClass}>{copy.regions}</label>
            <input
              id={`${fieldId}-regions`}
              type="text"
              value={regions}
              onChange={(e) => update('region_ids', e.target.value.split(',').map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value > 0))}
              className={inputClass}
              placeholder="225"
            />
          </div>
          <div>
            <label htmlFor={`${fieldId}-days`} className={labelClass}>{copy.days}</label>
            <input
              id={`${fieldId}-days`}
              type="number"
              min="1"
              max="14"
              value={String(config.lookback_days || 14)}
              onChange={(e) => update('lookback_days', Number(e.target.value))}
              className={inputClass}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${fieldId}-device`} className={labelClass}>{copy.devices}</label>
            <select
              id={`${fieldId}-device`}
              value={String(config.device_type_indicator || 'ALL')}
              onChange={(e) => update('device_type_indicator', e.target.value)}
              className={inputClass}
            >
              <option value="ALL">{copy.all}</option>
              <option value="DESKTOP">{copy.desktop}</option>
              <option value="MOBILE_AND_TABLET">{copy.phones}</option>
              <option value="MOBILE">{copy.mobile}</option>
              <option value="TABLET">{copy.tablets}</option>
            </select>
          </div>
          <div>
            <label htmlFor={`${fieldId}-location`} className={labelClass}>{copy.search}</label>
            <select
              id={`${fieldId}-location`}
              value={String(config.search_location || 'WEB_LOCATION')}
              onChange={(e) => update('search_location', e.target.value)}
              className={inputClass}
            >
              <option value="WEB_LOCATION">{copy.web}</option>
              <option value="ALL_LOCATIONS">{copy.allSearch}</option>
              <option value="ALL_LOCATIONS_ORGANIC">{copy.organic}</option>
              <option value="DYNAMIC_LOCATION_ALL">{copy.dynamic}</option>
              <option value="DYNAMIC_LOCATION_BASIC">{copy.basic}</option>
              <option value="DYNAMIC_LOCATION_ADDITIONAL">{copy.additional}</option>
            </select>
          </div>
        </div>
      </>}
    </div>
  );
}
