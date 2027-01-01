/**
 * ADR-0028 Phase 3 — Inline forms for adding a connector.
 *
 * Used by SpaceConnectorsTab as the body of expandable chip rows
 * (chevron-disclosure pattern). Replaces the AddConnectorModal popup.
 */
import { useId, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Loader2, ChevronDown, ChevronRight, KeyRound } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import {
  connectorsApi,
  CatalogueType,
  CatalogueField,
  OAuthClient,
  SpaceConnector,
} from '../api/connectorsApi';

function redirectUriHint(): string {
  if (typeof window === 'undefined') return '/api/v3/connectors/oauth/callback';
  return `${window.location.origin}/api/v3/connectors/oauth/callback`;
}

function extractErrorMessage(err: unknown): string | null {
  if (!err) return null;
  if (err instanceof Error) {
    try {
      const parsed = JSON.parse(err.message);
      return parsed?.error?.message ?? parsed?.message ?? err.message;
    } catch {
      return err.message;
    }
  }
  return null;
}

export function YandexConfirmation({ oauthState, authorizeUrl, onCollapse, onOAuthLaunched }: {
  oauthState: string;
  authorizeUrl: string;
  onCollapse: () => void;
  onOAuthLaunched?: (typeSlug: string) => void;
}) {
  const { t } = useLanguage();
  const fieldId = useId();
  const [confirmationCode, setConfirmationCode] = useState('');

  const handleCodeSubmit = () => {
    const code = confirmationCode.trim();
    if (!code) {
      toast.error(t('spaces.connectors.yandexCodeRequired'));
      return;
    }
    const query = new URLSearchParams({ state: oauthState, code });
    onOAuthLaunched?.('yandex');
    window.open(`/api/v3/connectors/oauth/callback?${query.toString()}`, '_self');
  };

  return (
    <div className="space-y-3 p-3 bg-[var(--bg-tertiary)]/50 rounded-b-lg border-x border-b border-[var(--border-primary)]">
      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
        {t('spaces.connectors.yandexCodeHint')}
      </p>
      <a
        href={authorizeUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-block text-sm text-[var(--text-primary)] underline"
      >
        {t('spaces.connectors.yandexOpenAuthorization')}
      </a>
      <div>
        <label htmlFor={`${fieldId}-code`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
          {t('spaces.connectors.yandexConfirmationCode')}
        </label>
        <input
          id={`${fieldId}-code`}
          type="text"
          autoComplete="one-time-code"
          value={confirmationCode}
          onChange={(e) => setConfirmationCode(e.target.value)}
          className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm font-mono"
        />
      </div>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCollapse}
          className="px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {t('spaces.connectors.cancelLogin')}
        </button>
        <button
          type="button"
          onClick={handleCodeSubmit}
          className="px-3 py-1.5 text-xs bg-primary-600 hover:bg-primary-700 text-white dark:text-slate-950 rounded-md"
        >
          {t('spaces.connectors.submitCode')}
        </button>
      </div>
    </div>
  );
}

// ─── Branded provider form (no chooser, single provider) ─────────────

export function OAuthClientFields({ slug, clientEnv, value, onChange }: {
  slug: string;
  clientEnv?: CatalogueType['client_env'];
  value: OAuthClient;
  onChange: (client: OAuthClient) => void;
}) {
  const fieldId = useId();
  const { t } = useLanguage();
  return (
    <>
      <div>
        <label htmlFor={`${fieldId}-1`} className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
          {t('spaces.connectors.clientId')}
        </label>
        <input
          id={`${fieldId}-1`}
          type="text"
          value={value.client_id}
          onChange={(e) => onChange({ ...value, client_id: e.target.value })}
          autoComplete="off"
          placeholder={clientEnv?.id}
          className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm font-mono"
        />
      </div>
      <div>
        <label htmlFor={`${fieldId}-2`} className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
          {t('spaces.connectors.clientSecret')}
        </label>
        <input
          id={`${fieldId}-2`}
          type="password"
          value={value.client_secret}
          onChange={(e) => onChange({ ...value, client_secret: e.target.value })}
          autoComplete="new-password"
          placeholder={clientEnv?.secret}
          className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm font-mono"
        />
      </div>
      <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
        {t('spaces.connectors.registerRedirectUri')} <code className="font-mono break-all">{slug === 'yandex' ? 'https://oauth.yandex.ru/verification_code' : redirectUriHint()}</code>{' '}
        {t('spaces.connectors.oauthDashboardHint')}
      </p>
    </>
  );
}

export function BrandedProviderForm({
  spaceId,
  selected,
  onCollapse,
  onOAuthLaunched,
}: {
  spaceId: number;
  selected: CatalogueType;
  onCollapse: () => void;
  onOAuthLaunched: (typeSlug: string) => void;
}) {
  const { t } = useLanguage();
  const fieldId = useId();
  const [displayName, setDisplayName] = useState(selected.display_name);
  const [scopes, setScopes] = useState<string[]>(selected.scopes_default);
  const [busy, setBusy] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [client, setClient] = useState({ client_id: '', client_secret: '' });
  const [oauthState, setOauthState] = useState<string | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState('');
  const [connectError, setConnectError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(selected.display_name);
    setScopes(selected.scopes_default);
    setAdvancedOpen(false);
    setClient({ client_id: '', client_secret: '' });
    setOauthState(null);
    setAuthorizeUrl('');
    setConnectError(null);
  }, [selected.slug, selected.display_name, selected.scopes_default]);

  const allScopeValues = useMemo(() => {
    const fromChoices = selected.scopes_choices.map((c) => c.value);
    const fromDefault = selected.scopes_default;
    return Array.from(new Set([...fromDefault, ...fromChoices]));
  }, [selected]);

  const toggleScope = (value: string) => {
    setScopes((prev) =>
      prev.includes(value) ? prev.filter((s) => s !== value) : [...prev, value]
    );
  };

  const handleConnect = async () => {
    if (!displayName.trim()) {
      toast.error('Display name is required');
      return;
    }
    const clientIdTrim = client.client_id.trim();
    const clientSecretTrim = client.client_secret.trim();
    if ((clientIdTrim || clientSecretTrim) && !(clientIdTrim && clientSecretTrim)) {
      toast.error('Provide BOTH client_id and client_secret in Advanced, or leave both blank.');
      return;
    }
    setConnectError(null);
    const win = selected.slug === 'yandex' ? null : window.open('', '_blank');
    if (!win && selected.slug !== 'yandex') {
      toast.error(t('spaces.connectors.popupBlocked'));
      return;
    }
    if (win) win.opener = null;
    setBusy(true);
    try {
      const body: Parameters<typeof connectorsApi.startOAuth>[1] = {
        type_slug: selected.slug,
        display_name: displayName.trim(),
        scopes,
      };
      if (clientIdTrim && clientSecretTrim) {
        body.client_overrides = {
          client_id: clientIdTrim,
          client_secret: clientSecretTrim,
        };
      }
      const { authorize_url, state } = await connectorsApi.startOAuth(spaceId, body);
      if (selected.slug === 'yandex') {
        setOauthState(state);
        setAuthorizeUrl(authorize_url);
        setBusy(false);
        window.open(authorize_url, '_blank', 'noopener,noreferrer');
        return;
      }
      win?.location.replace(authorize_url);
      onOAuthLaunched(selected.slug);
      onCollapse();
    } catch (err) {
      win?.close();
      const message = extractErrorMessage(err) || 'Failed to start OAuth flow';
      setConnectError(message);
      toast.error(message);
      setBusy(false);
    }
  };

  if (oauthState) {
    return <YandexConfirmation oauthState={oauthState} authorizeUrl={authorizeUrl}
      onCollapse={onCollapse} onOAuthLaunched={onOAuthLaunched} />;
  }

  return (
    <div className="space-y-3 p-3 bg-[var(--bg-tertiary)]/50 rounded-b-lg border-x border-b border-[var(--border-primary)]">
      <div>
        <label htmlFor={`${fieldId}-0`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
          Display name
        </label>
        <input
          id={`${fieldId}-0`}
          type="text"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm"
          placeholder={selected.display_name}
        />
      </div>

      {allScopeValues.length > 0 && (
        <div role="group" aria-labelledby={`${fieldId}-group-132`}>
          <span id={`${fieldId}-group-132`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            Scopes
          </span>
          <div className="space-y-0.5 p-2 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md max-h-40 overflow-y-auto">
            {allScopeValues.map((value) => {
              const choice = selected.scopes_choices.find((c) => c.value === value);
              return (
                <label
                  key={value}
                  className="flex items-center gap-2 px-2 py-1 rounded hover:bg-[var(--bg-tertiary)] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={scopes.includes(value)}
                    onChange={() => toggleScope(value)}
                    className="w-4 h-4"
                  />
                  <span className="text-sm text-[var(--text-primary)] flex-1">
                    {choice?.label ?? value}
                  </span>
                  <code className="text-xs text-[var(--text-tertiary)] font-mono">
                    {value}
                  </code>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {selected.slug !== 'google_agent' && <div className="border border-[var(--border-primary)] rounded-md overflow-hidden">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs text-left text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
        >
          {advancedOpen ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
          <KeyRound className="w-3.5 h-3.5" />
          <span className="flex-1">Advanced — use your own OAuth app credentials</span>
        </button>
        {advancedOpen && (
          <div className="p-3 space-y-2 border-t border-[var(--border-primary)] bg-[var(--bg-secondary)]/40">
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Leave blank to use the server&apos;s pre-configured client.
              Provide BOTH fields together to override — credentials are encrypted at rest.
            </p>
            <OAuthClientFields slug={selected.slug} clientEnv={selected.client_env} value={client} onChange={setClient} />
          </div>
        )}
      </div>}

      {connectError && <p role="alert" className="text-sm text-[var(--text-primary)]">{connectError}</p>}
      <FormActions onCollapse={onCollapse} onSubmit={handleConnect} busy={busy} oauth />
    </div>
  );
}

// ─── Custom type form (no chooser, single subtype) ───────────────────

export function CustomTypeForm({
  spaceId,
  selected,
  onCollapse,
  onOAuthLaunched,
  onApiKeyCreated,
}: {
  spaceId: number;
  selected: CatalogueType;
  onCollapse: () => void;
  onOAuthLaunched: (typeSlug: string) => void;
  onApiKeyCreated: (connector: SpaceConnector) => void;
}) {
  const { t: translate } = useLanguage();
  const fieldId = useId();
  const [displayName, setDisplayName] = useState('');
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(
    selected.fields.filter(field => field.default !== undefined).map(field => [field.key, field.default ?? ''])
  ));
  const [scopes, setScopes] = useState<string[]>(selected.scopes_default);
  const [busy, setBusy] = useState(false);
  const [vkCallbackUrl, setVkCallbackUrl] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName('');
    setValues(Object.fromEntries(
      selected.fields.filter(field => field.default !== undefined).map(field => [field.key, field.default ?? ''])
    ));
    setScopes(selected.scopes_default);
    setVkCallbackUrl(null);
  }, [selected.slug, selected.fields, selected.scopes_default]);

  const isOAuth = selected.auth_kind === 'oauth2';
  const allScopeValues = useMemo(() => {
    if (isOAuth) return [];
    return Array.from(new Set([
      ...selected.scopes_default,
      ...selected.scopes_choices.map((choice) => choice.value),
    ]));
  }, [isOAuth, selected]);

  const toggleScope = (value: string) => {
    setScopes((prev) => prev.includes(value) ? prev.filter((scope) => scope !== value) : [...prev, value]);
  };

  const handleConnect = async () => {
    if (!displayName.trim()) {
      toast.error('Display name is required');
      return;
    }
    for (const f of selected.fields) {
      if (f.required && !values[f.key]?.trim()) {
        toast.error(`${f.label} is required`);
        return;
      }
    }
    setBusy(true);
    try {
      if (isOAuth) {
        const scopesStr = values.scopes?.trim() ?? '';
        const scopes = scopesStr
          ? scopesStr.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
        const { authorize_url } = await connectorsApi.startOAuth(spaceId, {
          type_slug: selected.slug,
          display_name: displayName.trim(),
          scopes,
          custom_definition: {
            client_id: values.client_id ?? '',
            authorize_url: values.authorize_url ?? '',
            token_url: values.token_url ?? '',
            ...(scopesStr ? { scopes: scopesStr } : {}),
          },
          fields: { client_secret: values.client_secret ?? '' },
        });
        const win = window.open(authorize_url, '_blank', 'noopener,noreferrer');
        if (!win) {
          toast.error(translate('spaces.connectors.popupBlocked'));
          setBusy(false);
          return;
        }
        onOAuthLaunched(selected.slug);
        onCollapse();
      } else {
        const fields: Record<string, string> = {};
        for (const f of selected.fields) {
          const v = values[f.key];
          if (v && v.trim()) fields[f.key] = v.trim();
        }
        const connector = await connectorsApi.createApiKey(spaceId, {
          type_slug: selected.slug,
          display_name: displayName.trim(),
          fields,
          ...(allScopeValues.length > 0 ? { scopes } : {}),
        });
        toast.success('Connector saved');
        onApiKeyCreated(connector);
        if (selected.slug === 'vk') {
          const setup = await connectorsApi.setupVk(spaceId, connector.id, {
            provision: connector.scopes_granted?.includes('manage') ?? false,
          });
          setBusy(false);
          if (setup.callback_url) {
            setVkCallbackUrl(setup.callback_url);
            return;
          }
        }
        onCollapse();
      }
    } catch (err) {
      toast.error(extractErrorMessage(err) || 'Failed to create connector');
      setBusy(false);
    }
  };

  if (vkCallbackUrl) {
    return (
      <div className="space-y-3 p-3 bg-[var(--bg-tertiary)]/50 rounded-b-lg border-x border-b border-[var(--border-primary)]">
        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
          {translate('spaces.connectors.vkCallbackHint')}
        </p>
        <div>
          <label htmlFor={`${fieldId}-vk-callback`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            {translate('spaces.connectors.vkCallbackUrl')}
          </label>
          <input
            id={`${fieldId}-vk-callback`}
            type="text"
            readOnly
            value={vkCallbackUrl}
            onFocus={event => event.currentTarget.select()}
            className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm font-mono"
          />
        </div>
        <div className="flex justify-end">
          <button type="button" onClick={onCollapse} className="px-3 py-1.5 text-xs bg-primary-600 text-white dark:text-slate-950 rounded-md">
            {translate('common.done')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 p-3 bg-[var(--bg-tertiary)]/50 rounded-b-lg border-x border-b border-[var(--border-primary)]">
      <div>
        <label htmlFor={`${fieldId}-3`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
          Display name
        </label>
        <input
          id={`${fieldId}-3`}
          type="text"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          placeholder="e.g. Linear · prod"
          className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm"
        />
      </div>

      {selected.fields.map((f) => (
        <FieldInput
          key={f.key}
          field={f}
          value={values[f.key] ?? ''}
          onChange={(v) => setValues((prev) => ({ ...prev, [f.key]: v }))}
        />
      ))}

      {allScopeValues.length > 0 && (
        <div role="group" aria-labelledby={`${fieldId}-scopes`}>
          <span id={`${fieldId}-scopes`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            {translate('spaces.connectors.scopes')}
          </span>
          <div className="space-y-0.5 p-2 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md max-h-40 overflow-y-auto">
            {allScopeValues.map((value) => {
              const choice = selected.scopes_choices.find((item) => item.value === value);
              return (
                <label key={value} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-[var(--bg-tertiary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={scopes.includes(value)}
                    onChange={() => toggleScope(value)}
                    className="w-4 h-4"
                  />
                  <span className="text-sm text-[var(--text-primary)] flex-1">{choice?.label ?? value}</span>
                  <code className="text-xs text-[var(--text-secondary)] font-mono">{value}</code>
                </label>
              );
            })}
          </div>
        </div>
      )}

      <FormActions onCollapse={onCollapse} onSubmit={handleConnect} busy={busy} oauth={isOAuth} />
    </div>
  );
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: CatalogueField;
  value: string;
  onChange: (v: string) => void;
}) {
  const fieldId = useId();
  const inputType =
    field.type === 'password'
      ? 'password'
      : field.type === 'url'
        ? 'url'
        : 'text';
  return (
    <div>
      <label htmlFor={fieldId} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
        {field.label}
        {field.required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      {field.type === 'select' ? (
        <select
          id={fieldId}
          value={value}
          onChange={event => onChange(event.target.value)}
          className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm"
        >
          {field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : (
        <input
          id={fieldId}
          type={inputType}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={field.type === 'password' ? 'new-password' : 'off'}
          className="w-full px-3 py-1.5 bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-md text-[var(--text-primary)] text-sm font-mono"
        />
      )}
    </div>
  );
}

function FormActions({
  onCollapse,
  onSubmit,
  busy,
  oauth,
}: {
  onCollapse: () => void;
  onSubmit: () => void;
  busy: boolean;
  oauth: boolean;
}) {
  return (
    <div className="flex justify-end gap-2 pt-1">
      <button
        type="button"
        onClick={onCollapse}
        className="px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={onSubmit}
        disabled={busy}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-primary-600 hover:bg-primary-700 text-white dark:text-slate-950 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {busy ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : oauth ? (
          <ExternalLink className="w-3.5 h-3.5" />
        ) : null}
        {busy ? 'Working…' : oauth ? 'Connect' : 'Save'}
      </button>
    </div>
  );
}
