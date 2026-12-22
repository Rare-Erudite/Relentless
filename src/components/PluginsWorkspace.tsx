import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Play,
  Plug,
  Plus,
  Search,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import type { PluginCatalogItem, PluginCategory } from '../types.ts';
import { apiFetch } from '../lib/api.ts';

interface PluginsWorkspaceProps {
  plugins: PluginCatalogItem[];
  onPluginsChange: (plugins: PluginCatalogItem[]) => void;
  persistentEncryption: boolean;
}

const CATEGORIES: Array<'All' | 'Connected' | PluginCategory> = [
  'All',
  'Connected',
  'Code & Git',
  'Hosting & Cloud',
  'Databases & Auth',
  'Productivity',
  'Messaging',
  'Design & Media',
  'Analytics & Monitoring',
  'Payments & Commerce',
  'Automation & AI',
  'Storage',
  'CRM & Support',
  'Custom',
];

export function PluginsWorkspace({
  plugins,
  onPluginsChange,
  persistentEncryption,
}: PluginsWorkspaceProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'All' | 'Connected' | PluginCategory>('All');
  const [connecting, setConnecting] = useState<PluginCatalogItem | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [extraValues, setExtraValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Custom plugin creator modal
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [customHeader, setCustomHeader] = useState('Authorization');
  const [customHealth, setCustomHealth] = useState('');
  const [customToken, setCustomToken] = useState('');

  // Action runner modal
  const [runnerPlugin, setRunnerPlugin] = useState<PluginCatalogItem | null>(null);
  const [selectedActionId, setSelectedActionId] = useState('');
  const [actionFields, setActionFields] = useState<Record<string, string>>({});
  const [actionOutput, setActionOutput] = useState('');

  const connectedCount = useMemo(() => plugins.filter((p) => p.connected).length, [plugins]);

  useEffect(() => {
    if (!connecting && !customOpen && !runnerPlugin) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (runnerPlugin) setRunnerPlugin(null);
        else if (customOpen) setCustomOpen(false);
        else if (connecting) setConnecting(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [connecting, customOpen, runnerPlugin]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plugins.filter((p) => {
      if (category === 'Connected' && !p.connected) return false;
      if (category !== 'All' && category !== 'Connected' && p.category !== category) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [plugins, query, category]);

  function openConnectModal(plugin: PluginCatalogItem) {
    setConnecting(plugin);
    setTokenInput('');
    setExtraValues({});
    setError('');
    setNotice('');
  }

  function openRunner(plugin: PluginCatalogItem) {
    setRunnerPlugin(plugin);
    setSelectedActionId(plugin.actions?.[0]?.id || '');
    setActionFields({});
    setActionOutput('');
    setError('');
  }

  async function handleConnectSubmit(e: FormEvent) {
    e.preventDefault();
    if (!connecting) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ plugins: PluginCatalogItem[]; accountLabel?: string }>(
        `/api/plugins/${encodeURIComponent(connecting.id)}/connect`,
        {
          method: 'POST',
          body: JSON.stringify({
            token: tokenInput.trim(),
            extraFields: extraValues,
          }),
        }
      );
      onPluginsChange(res.plugins);
      setNotice(`Connected ${connecting.name}${res.accountLabel ? ` (${res.accountLabel})` : ''}.`);
      setConnecting(null);
      setTokenInput('');
      setExtraValues({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect plugin.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect(plugin: PluginCatalogItem) {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ plugins: PluginCatalogItem[] }>(
        `/api/plugins/${encodeURIComponent(plugin.id)}/disconnect`,
        { method: 'DELETE' }
      );
      onPluginsChange(res.plugins);
      setNotice(`Disconnected ${plugin.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect.');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddCustom(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ plugins: PluginCatalogItem[] }>('/api/plugins/custom', {
        method: 'POST',
        body: JSON.stringify({
          name: customName.trim(),
          description: customDesc.trim() || 'Custom REST plugin',
          baseUrl: customUrl.trim(),
          authHeader: customHeader.trim() || 'Authorization',
          healthPath: customHealth.trim() || undefined,
          token: customToken.trim() || undefined,
        }),
      });
      onPluginsChange(res.plugins);
      setNotice(`Added custom plugin "${customName.trim()}".`);
      setCustomOpen(false);
      setCustomName('');
      setCustomDesc('');
      setCustomUrl('');
      setCustomHeader('Authorization');
      setCustomHealth('');
      setCustomToken('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add custom plugin.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCustom(plugin: PluginCatalogItem) {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ plugins: PluginCatalogItem[] }>(
        `/api/plugins/custom/${encodeURIComponent(plugin.id)}`,
        { method: 'DELETE' }
      );
      onPluginsChange(res.plugins);
      setNotice(`Removed ${plugin.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove custom plugin.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunAction(e: FormEvent) {
    e.preventDefault();
    if (!runnerPlugin || !selectedActionId) return;
    setBusy(true);
    setActionOutput('');
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; summary: string; data?: unknown }>(
        `/api/plugins/${encodeURIComponent(runnerPlugin.id)}/action`,
        {
          method: 'POST',
          body: JSON.stringify({
            action: selectedActionId,
            params: actionFields,
          }),
        }
      );
      setActionOutput(`${res.summary}\n\n${JSON.stringify(res.data ?? {}, null, 2)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  }

  const activeActionDef = runnerPlugin?.actions?.find((a) => a.id === selectedActionId) || null;

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
              Plugins
            </h1>
            <p className="mt-1 text-sm text-lab-muted">
              {connectedCount} connected · {plugins.length} available — connect GitHub, Vercel, Supabase, or add any custom API.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setError('');
              setCustomOpen(true);
            }}
            className="bg-accent flex h-10 items-center gap-2 rounded-lg px-4 text-xs font-semibold whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>Add custom plugin</span>
          </button>
        </div>

        {!persistentEncryption && (
          <p className="rounded-xl border border-lab bg-lab-surface px-4 py-2.5 text-xs text-lab-muted">
            Plugin tokens stay encrypted in server memory for this session. Add <span className="font-mono text-lab">PLUGIN_ENCRYPTION_KEY</span> in Secrets to keep them across server restarts.
          </p>
        )}

        {notice && (
          <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
            {notice}
          </p>
        )}
        {error && !connecting && !customOpen && !runnerPlugin && (
          <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
            {error}
          </p>
        )}

        {/* Search & Category filters */}
        <div className="space-y-3">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-lab-subtle" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search plugins (GitHub, Vercel, Supabase, Slack...)"
              className="focus-accent h-10 w-full rounded-xl border border-lab-strong bg-lab-surface pl-9 pr-3 text-sm text-lab outline-none"
            />
          </div>

          <div className="flex flex-nowrap gap-1.5 overflow-x-auto pb-1 no-scrollbar sm:flex-wrap sm:overflow-visible sm:pb-0">
            {CATEGORIES.map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-accent'
                      : 'border border-lab bg-lab-surface text-lab-muted hover-lab hover:text-lab'
                  }`}
                >
                  {cat}
                  {cat === 'Connected' && connectedCount > 0 ? ` (${connectedCount})` : ''}
                </button>
              );
            })}
          </div>
        </div>

        {/* Plugins grid */}
        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-lab bg-lab-surface p-8 text-center">
            <Plug className="mx-auto h-6 w-6 text-lab-subtle" />
            <p className="mt-2 text-sm text-lab-muted">No plugins match your filter.</p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((plugin) => (
              <div
                key={plugin.id}
                className="flex flex-col justify-between rounded-2xl border border-lab bg-lab-surface p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-lab">{plugin.name}</h3>
                        {plugin.connected && (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-label="Connected" />
                        )}
                      </div>
                      <p className="text-[11px] font-medium text-lab-subtle">{plugin.category}</p>
                    </div>
                    {plugin.website && (
                      <a
                        href={plugin.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-lab-subtle hover-lab hover:text-lab"
                        aria-label={`Open ${plugin.name} website`}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>

                  <p className="mt-2.5 text-xs leading-relaxed text-lab-muted">
                    {plugin.description}
                  </p>

                  {plugin.connected && (
                    <p className="mt-2 font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                      {plugin.accountLabel || 'Connected'} · ••••{plugin.last4}
                    </p>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 pt-3 border-t border-lab">
                  {plugin.connected ? (
                    <>
                      {plugin.supportsActions && plugin.actions && plugin.actions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => openRunner(plugin)}
                          className="bg-accent flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
                        >
                          <Play className="h-3 w-3" />
                          <span>Actions</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDisconnect(plugin)}
                        disabled={busy}
                        className="flex h-8 items-center gap-1 rounded-lg border border-lab px-2.5 text-xs font-medium text-lab-muted hover-lab hover:text-lab"
                      >
                        <Unplug className="h-3 w-3" />
                        <span>Disconnect</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openConnectModal(plugin)}
                      className="flex h-8 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-semibold text-lab hover-lab"
                    >
                      <Plug className="h-3 w-3" />
                      <span>Connect</span>
                    </button>
                  )}
                  {plugin.isCustom && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteCustom(plugin)}
                      disabled={busy}
                      className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-lab-subtle hover:text-red-500"
                      aria-label={`Remove ${plugin.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Connect Plugin Modal */}
      {connecting && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConnecting(null);
          }}
        >
          <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-2xl border border-lab bg-lab-surface p-5 sm:p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-lab">Connect {connecting.name}</h2>
                <p className="mt-1 text-xs text-lab-muted">{connecting.description}</p>
              </div>
              <button
                type="button"
                onClick={() => setConnecting(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-lab-subtle hover-lab"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConnectSubmit} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-lab-muted">
                  {connecting.authLabel}
                </label>
                <input
                  type="password"
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste token, API key, or webhook URL"
                  className="focus-accent mt-1 h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
                />
              </div>

              {connecting.extraFields?.map((field) => (
                <div key={field.name}>
                  <label className="block text-xs font-medium text-lab-muted">{field.label}</label>
                  <input
                    type="text"
                    required={field.required}
                    value={extraValues[field.name] || ''}
                    onChange={(e) =>
                      setExtraValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    placeholder={field.placeholder}
                    className="focus-accent mt-1 h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
                  />
                </div>
              ))}

              {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setConnecting(null)}
                  className="h-9 rounded-lg border border-lab px-3 text-xs font-medium text-lab-muted hover-lab"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="bg-accent h-9 rounded-lg px-4 text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Verifying...' : connecting.supportsLiveVerify ? 'Verify & Connect' : 'Save Connection'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom Plugin Creator Modal */}
      {customOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCustomOpen(false);
          }}
        >
          <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-2xl border border-lab bg-lab-surface p-5 sm:p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-lab">Add custom plugin</h2>
                <p className="mt-1 text-xs text-lab-muted">Connect any external HTTPS REST API or MCP endpoint.</p>
              </div>
              <button
                type="button"
                onClick={() => setCustomOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-lab-subtle hover-lab"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleAddCustom} className="mt-4 space-y-3">
              <input
                type="text"
                required
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Plugin name (e.g. My Internal API)"
                className="focus-accent h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
              />
              <input
                type="url"
                required
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="Base URL (https://api.example.com)"
                className="focus-accent h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
              />
              <input
                type="text"
                value={customDesc}
                onChange={(e) => setCustomDesc(e.target.value)}
                placeholder="Short description"
                className="focus-accent h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
              />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={customHeader}
                  onChange={(e) => setCustomHeader(e.target.value)}
                  placeholder="Auth header (Authorization)"
                  className="focus-accent h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
                />
                <input
                  type="text"
                  value={customHealth}
                  onChange={(e) => setCustomHealth(e.target.value)}
                  placeholder="Health path (optional)"
                  className="focus-accent h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
                />
              </div>
              <input
                type="password"
                value={customToken}
                onChange={(e) => setCustomToken(e.target.value)}
                placeholder="API key / token (optional)"
                className="focus-accent h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
              />
              {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCustomOpen(false)}
                  className="h-9 rounded-lg border border-lab px-3 text-xs font-medium text-lab-muted hover-lab"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="bg-accent h-9 rounded-lg px-4 text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Adding...' : 'Add plugin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Action Runner Modal */}
      {runnerPlugin && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRunnerPlugin(null);
          }}
        >
          <div className="w-full max-w-xl max-h-[92dvh] overflow-y-auto rounded-2xl border border-lab bg-lab-surface p-5 sm:p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-lab">{runnerPlugin.name} actions</h2>
                <p className="mt-1 text-xs text-lab-muted">{runnerPlugin.accountLabel || 'Connected'}</p>
              </div>
              <button
                type="button"
                onClick={() => setRunnerPlugin(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-lab-subtle hover-lab"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleRunAction} className="mt-4 space-y-3">
              <select
                value={selectedActionId}
                onChange={(e) => {
                  setSelectedActionId(e.target.value);
                  setActionFields({});
                  setActionOutput('');
                }}
                className="focus-accent h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
              >
                {(runnerPlugin.actions || []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}{a.sensitive ? ' (Sensitive)' : ''}
                  </option>
                ))}
              </select>

              {activeActionDef && (
                <p className="text-xs text-lab-muted">{activeActionDef.description}</p>
              )}

              {activeActionDef?.fields?.map((f) => (
                <div key={f.name}>
                  <label className="block text-xs font-medium text-lab-muted">{f.label}</label>
                  {f.type === 'textarea' ? (
                    <textarea
                      rows={3}
                      required={f.required}
                      value={actionFields[f.name] || ''}
                      onChange={(e) =>
                        setActionFields((prev) => ({ ...prev, [f.name]: e.target.value }))
                      }
                      placeholder={f.placeholder}
                      className="focus-accent mt-1 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 py-2 text-xs text-lab outline-none"
                    />
                  ) : (
                    <input
                      type="text"
                      required={f.required}
                      value={actionFields[f.name] || ''}
                      onChange={(e) =>
                        setActionFields((prev) => ({ ...prev, [f.name]: e.target.value }))
                      }
                      placeholder={f.placeholder}
                      className="focus-accent mt-1 h-10 w-full rounded-lg border border-lab-strong bg-lab-muted px-3 text-sm text-lab outline-none"
                    />
                  )}
                </div>
              ))}

              {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="bg-accent flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{busy ? 'Running...' : 'Run action'}</span>
                </button>
              </div>
            </form>

            {actionOutput && (
              <pre className="mt-4 max-h-72 overflow-auto rounded-xl border border-lab bg-lab-muted p-3 text-[11px] leading-relaxed text-lab">
                {actionOutput}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
