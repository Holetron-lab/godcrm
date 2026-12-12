import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/shared/components/ui/Button';
import { Checkbox } from '@/shared/components/ui/Checkbox';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import { connectorsApi, type McpTool, type SpaceConnector } from '../api/connectorsApi';

function catalogTools(connector: SpaceConnector): McpTool[] {
  const catalog = connector.custom_definition?.tool_catalog;
  if (!Array.isArray(catalog)) return [];
  return catalog.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const entry = value as Record<string, unknown>;
    if (typeof entry.public_name !== 'string') return [];
    const approvedHash = typeof entry.approved_definition_hash === 'string' ? entry.approved_definition_hash : null;
    const currentHash = typeof entry.definition_hash === 'string' ? entry.definition_hash : null;
    const removed = entry.discovery_state === 'removed';
    return [{
      ...entry,
      name: entry.public_name,
      description: typeof entry.description === 'string' ? entry.description : undefined,
      inputSchema: entry.inputSchema && typeof entry.inputSchema === 'object' && !Array.isArray(entry.inputSchema)
        ? entry.inputSchema as Record<string, unknown> : undefined,
      annotations: entry.annotations && typeof entry.annotations === 'object' && !Array.isArray(entry.annotations)
        ? entry.annotations as McpTool['annotations'] : undefined,
      diff_state: removed ? 'removed' : !approvedHash ? 'new' : approvedHash === currentHash ? 'unchanged' : 'changed',
    } as McpTool];
  });
}

function extractErrorCode(cause: unknown): string {
  if (!(cause instanceof Error)) return 'failed';
  try {
    const parsed = JSON.parse(cause.message);
    return typeof parsed?.error?.code === 'string' ? parsed.error.code : 'failed';
  } catch {
    return 'failed';
  }
}

export function RemoteMcpTools({ connector, spaceId, disabled, busy, onBusyChange }: {
  connector: SpaceConnector; spaceId: number; disabled: boolean;
  busy: string | null; onBusyChange: (action: 'discover' | 'save' | null) => void;
}) {
  const { t } = useLanguage();
  const client = useQueryClient();
  const isGoogle = connector.type_slug === 'google_workspace_mcp';
  const persisted = connector.custom_definition?.allowed_tools;
  const approved = Array.isArray(persisted) ? persisted.filter((name): name is string => typeof name === 'string') : [];
  const [selected, setSelected] = useState<string[]>(approved);
  const [tools, setTools] = useState<McpTool[] | null>(() => (
    isGoogle && (connector.custom_definition?.discovered_at || approved.length > 0) ? catalogTools(connector) : null
  ));
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (connector.status === 'revoked') return null;
  const definition = connector.custom_definition;
  const googleMode = definition?.mode === 'interactive' ? 'interactive' : 'readonly';
  const sourceId = typeof definition?.source_connector_id === 'number' ? definition.source_connector_id : null;
  const source = client.getQueryData<SpaceConnector[]>(['connectors', 'list', spaceId])
    ?.find(row => row.id === sourceId);
  const sourceName = source ? `${source.display_name}${source.account_label ? ` · ${source.account_label}` : ''}` : `#${sourceId}`;
  const knownError = ['google_scope_missing', 'connector_source_unavailable', 'approval_required', 'tool_definition_stale', 'tool_not_permitted'].includes(errorCode || '');

  return <div className="space-y-3">
    {isGoogle && <div className="text-xs text-[var(--text-secondary)] space-y-1">
      <p>{t('spaces.connectors.remote.googleProductLabel', {
        product: t(`spaces.connectors.remote.${String(definition?.product || '')}Product`),
      })}</p>
      <p>{t('spaces.connectors.remote.googleSourceLabel', { name: sourceName })}</p>
    </div>}
    <p className="text-xs text-[var(--text-secondary)]">{t(`spaces.connectors.remote.${isGoogle
      ? googleMode === 'interactive' ? 'googleInteractiveHint' : 'googleReadonlyHint'
      : 'permissionsHint'}`)}</p>
    <Button type="button" variant="secondary" size="sm" disabled={disabled || busy !== null} loading={busy === 'discover'}
      onClick={async () => {
        onBusyChange('discover'); setErrorCode(null); setSaved(false);
        try { setTools(await connectorsApi.discoverTools(spaceId, connector.id)); }
        catch (cause) { setErrorCode(extractErrorCode(cause)); }
        finally { onBusyChange(null); }
      }}>{t('spaces.connectors.remote.discover')}</Button>
    {isGoogle && definition?.product !== 'people' && <Button type="button" variant="secondary" size="sm"
      disabled={disabled || busy !== null} loading={busy === 'save'}
      onClick={async () => {
        onBusyChange('save'); setErrorCode(null); setSaved(false);
        try {
          const updated = await connectorsApi.setGoogleWorkspaceMode(
            spaceId, connector.id, googleMode === 'readonly' ? 'interactive' : 'readonly',
          );
          client.setQueryData<SpaceConnector[]>(['connectors', 'list', spaceId], rows => rows?.map(row => row.id === updated.id ? updated : row));
          setTools(null);
          setSelected([]);
        } catch (cause) { setErrorCode(extractErrorCode(cause)); }
        finally { onBusyChange(null); }
      }}>{t(`spaces.connectors.remote.${googleMode === 'readonly' ? 'googleEnableInteractive' : 'googleEnableReadonly'}`)}</Button>}
    {(tools !== null || approved.length > 0) && <fieldset disabled={disabled || busy !== null} className="space-y-2 min-w-0">
      <legend className="text-sm text-[var(--text-primary)]">{t('spaces.connectors.remote.permissions')}</legend>
      {tools?.length === 0 && <p className="text-sm text-[var(--text-secondary)]">{t('spaces.connectors.remote.noTools')}</p>}
      {Array.from(new Set([...approved, ...(tools ?? []).map(tool => tool.name)])).map(name => {
        const tool = tools?.find(item => item.name === name);
        const unavailable = isGoogle && (tool?.discovery_state === 'removed'
          || (googleMode === 'readonly' && tool?.annotations?.readOnlyHint !== true));
        return <div key={name} className="break-words [overflow-wrap:anywhere]">
          <Checkbox label={name} checked={selected.includes(name) && !unavailable}
            disabled={disabled || busy !== null || unavailable || (!selected.includes(name) && selected.length >= 100)}
            onCheckedChange={checked => {
              setSaved(false);
              setSelected(names => checked === true ? [...names, name] : names.filter(item => item !== name));
            }} />
          {isGoogle && tool?.diff_state && <p className="pl-8 text-xs text-[var(--text-secondary)]">
            {t(`spaces.connectors.remote.diff.${tool.diff_state}`)}
          </p>}
          {tool?.description && <p className="pl-8 text-xs text-[var(--text-secondary)]">{tool.description}</p>}
          {isGoogle && tool?.inputSchema && <details className="pl-8 text-xs text-[var(--text-secondary)]">
            <summary className="cursor-pointer">{t('spaces.connectors.remote.inputSchema')}</summary>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
          </details>}
        </div>;
      })}
      <Button type="button" variant="secondary" size="sm" disabled={disabled || busy !== null} loading={busy === 'save'}
        onClick={async () => {
          onBusyChange('save'); setErrorCode(null); setSaved(false);
          const permitted = isGoogle
            ? selected.filter(name => {
              const tool = tools?.find(item => item.name === name);
              return tool?.discovery_state === 'active'
                && (googleMode === 'interactive' || tool.annotations?.readOnlyHint === true);
            })
            : selected;
          try {
            const updated = await connectorsApi.setAllowedTools(spaceId, connector.id, permitted);
            client.setQueryData<SpaceConnector[]>(['connectors', 'list', spaceId], rows => rows?.map(row => row.id === updated.id ? updated : row));
            if (isGoogle) {
              setTools(catalogTools(updated));
              const updatedAllowed = updated.custom_definition?.allowed_tools;
              setSelected(Array.isArray(updatedAllowed) ? updatedAllowed.filter((name): name is string => typeof name === 'string') : []);
            }
            setSaved(true);
          } catch (cause) { setErrorCode(extractErrorCode(cause)); }
          finally { onBusyChange(null); }
        }}>{t('spaces.connectors.remote.saveTools')}</Button>
    </fieldset>}
    {saved && <p role="status" className="text-sm text-[var(--text-secondary)]">{t('spaces.connectors.remote.savedTools')}</p>}
    {errorCode && <p role="alert" className="text-sm text-red-700 dark:text-red-400">
      {t(knownError ? `spaces.connectors.remote.errors.${errorCode}` : 'spaces.connectors.remote.toolsFailed')}
    </p>}
  </div>;
}
