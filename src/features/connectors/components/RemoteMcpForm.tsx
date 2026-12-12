import { useId, useState } from 'react';
import { Button } from '@/shared/components/ui/Button';
import { Input } from '@/shared/components/ui/Input';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import {
  connectorsApi, googleWorkspaceProducts,
  type CatalogueType, type GoogleWorkspaceProduct, type SpaceConnector,
} from '../api/connectorsApi';

export const isRemoteMcp = (slug: string) => ['custom_mcp', 'custom_blender_mcp', 'custom_godcrm_mcp', 'google_workspace_mcp'].includes(slug);

function GoogleWorkspaceMcpForm({ spaceId, selected, connectors, onCreated }: {
  spaceId: number; selected: CatalogueType; connectors: SpaceConnector[]; onCreated: () => void;
}) {
  const { t } = useLanguage();
  const id = useId();
  const [name, setName] = useState(selected.display_name);
  const [product, setProduct] = useState<GoogleWorkspaceProduct>('drive');
  const [sourceId, setSourceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const sources = connectors.filter(connector => connector.type_slug === 'google_agent' && connector.status === 'active');
  return <form className="space-y-3 p-4" onSubmit={async event => {
    event.preventDefault();
    if (busy || !name.trim() || !sourceId) return;
    setBusy(true);
    setError(false);
    try {
      await connectorsApi.createMcp(spaceId, {
        type_slug: selected.slug, display_name: name.trim(), product,
        source_connector_id: Number(sourceId), allowed_tools: [],
      });
      onCreated();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }}>
    <p className="text-sm text-[var(--text-secondary)]">{t('spaces.connectors.remote.googleHint')}</p>
    <Input id={`${id}-name`} label={t('spaces.connectors.mcp.displayName')} value={name}
      onChange={event => setName(event.target.value)} required maxLength={200} disabled={busy} />
    <div>
      <label htmlFor={`${id}-product`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
        {t('spaces.connectors.remote.googleProduct')}
      </label>
      <select id={`${id}-product`} value={product} disabled={busy}
        onChange={event => setProduct(event.target.value as GoogleWorkspaceProduct)}
        className="w-full px-3 py-2 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-sm text-[var(--text-primary)]">
        {googleWorkspaceProducts.map(value => <option key={value} value={value}>
          {t(`spaces.connectors.remote.${value}Product`)}
        </option>)}
      </select>
    </div>
    <div>
      <label htmlFor={`${id}-source`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
        {t('spaces.connectors.remote.googleSource')}
      </label>
      <select id={`${id}-source`} value={sourceId} disabled={busy} required onChange={event => setSourceId(event.target.value)}
        className="w-full px-3 py-2 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-sm text-[var(--text-primary)]">
        <option value="">{t('spaces.connectors.remote.googleSourceSelect')}</option>
        {sources.map(source => <option key={source.id} value={source.id}>
          {source.display_name}{source.account_label ? ` · ${source.account_label}` : ''} (#{source.id})
        </option>)}
      </select>
    </div>
    {sources.length === 0 && <p className="text-xs text-[var(--text-secondary)]">{t('spaces.connectors.remote.googleNoSources')}</p>}
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{t('spaces.connectors.remote.googleCreateFailed')}</p>}
    <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={busy || !name.trim() || !sourceId}>
      {t('spaces.connectors.remote.save')}
    </Button>
  </form>;
}

export function RemoteMcpForm({ spaceId, selected, connectors, onCreated }: {
  spaceId: number; selected: CatalogueType; connectors: SpaceConnector[]; onCreated: () => void;
}) {
  const { t } = useLanguage();
  const id = useId();
  const [name, setName] = useState(selected.display_name);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (selected.slug === 'google_workspace_mcp') {
    return <GoogleWorkspaceMcpForm spaceId={spaceId} selected={selected} connectors={connectors} onCreated={onCreated} />;
  }
  return <form className="space-y-3 p-4" onSubmit={async event => {
    event.preventDefault();
    if (busy || !name.trim() || !event.currentTarget.checkValidity()) return;
    setBusy(true);
    setError(false);
    try {
      await connectorsApi.createMcp(spaceId, {
        type_slug: selected.slug, display_name: name.trim(),
        fields: { url: url.trim(), ...(token ? { bearer_token: token } : {}) }, allowed_tools: [],
      });
      setToken('');
      onCreated();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }}>
    <p className="text-sm text-[var(--text-secondary)]">{t('spaces.connectors.remote.httpsHint')}</p>
    {selected.slug === 'custom_blender_mcp' && <p className="text-sm text-[var(--text-secondary)]">{t('spaces.connectors.remote.blenderHint')}</p>}
    {selected.slug === 'custom_godcrm_mcp' && <p className="text-sm text-[var(--text-secondary)]">{t('spaces.connectors.remote.godcrmHint')}</p>}
    <Input id={`${id}-name`} label={t('spaces.connectors.mcp.displayName')} value={name}
      onChange={event => setName(event.target.value)} required maxLength={200} disabled={busy} />
    <Input id={`${id}-url`} label={t('spaces.connectors.remote.url')} type="url" pattern="https://.*" required maxLength={2048}
      value={url} onChange={event => setUrl(event.target.value)} disabled={busy} autoComplete="off" />
    <Input id={`${id}-token`} label={t('spaces.connectors.remote.token')} type="password" autoComplete="new-password"
      value={token} onChange={event => setToken(event.target.value)} disabled={busy} maxLength={8192} />
    <p className="text-xs text-[var(--text-secondary)]">{t('spaces.connectors.remote.secretHint')}</p>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{t('spaces.connectors.remote.createFailed')}</p>}
    <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={busy || !name.trim()}>
      {t('spaces.connectors.remote.save')}
    </Button>
  </form>;
}
