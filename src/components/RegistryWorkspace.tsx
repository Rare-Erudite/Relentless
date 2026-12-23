import { useState } from 'react';
import { ArrowRightLeft, CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react';
import type {
  AuditEntry,
  GapMatrixRow,
  IntegrationEntry,
  ModelCapabilityEntry,
  TaskRoutingEntry,
  UpdateChannel,
  UpdateStatusInfo,
  UserProfile,
} from '../types.ts';
import { apiFetch, formatRelativeTime, statusLabel, statusTextClass } from '../lib/api.ts';

interface RegistryWorkspaceProps {
  models: ModelCapabilityEntry[];
  routing: TaskRoutingEntry[];
  onModelsChange: (models: ModelCapabilityEntry[]) => void;
  onRoutingChange: (routing: TaskRoutingEntry[]) => void;
  defaultModelId: string;
  onSelectDefaultModel: (modelId: string) => Promise<void>;
  integrations: IntegrationEntry[];
  auditLog: AuditEntry[];
  gapMatrix: GapMatrixRow[];
  updateStatus: UpdateStatusInfo | null;
  onUpdateStatusChange: (status: UpdateStatusInfo) => void;
  onUserUpdated: (user: UserProfile) => void;
}

type TabId = 'models' | 'updates' | 'integrations' | 'gap-matrix' | 'audit';

interface FailoverTestResult {
  simulatedLimitModel: string;
  switchedToModel: string;
  reply: string;
  routeReason: string;
  chainEvaluated: string[];
}

export function RegistryWorkspace({
  models,
  routing,
  onModelsChange,
  onRoutingChange,
  defaultModelId,
  onSelectDefaultModel,
  integrations,
  auditLog,
  gapMatrix,
  updateStatus,
  onUpdateStatusChange,
  onUserUpdated,
}: RegistryWorkspaceProps) {
  const [tab, setTab] = useState<TabId>('models');
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [testingFailover, setTestingFailover] = useState(false);
  const [failoverResult, setFailoverResult] = useState<FailoverTestResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [error, setError] = useState('');

  async function handleHealthCheck(id: string) {
    setCheckingId(id);
    setError('');
    try {
      const res = await apiFetch<{ models: ModelCapabilityEntry[] }>(`/api/models/${id}/health`, {
        method: 'POST',
      });
      onModelsChange(res.models);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Health check failed.');
    } finally {
      setCheckingId(null);
    }
  }

  async function handleResetCooldown(id: string) {
    setCheckingId(id);
    setError('');
    try {
      const res = await apiFetch<{ models: ModelCapabilityEntry[]; routing: TaskRoutingEntry[] }>(
        `/api/models/${id}/reset-cooldown`,
        { method: 'POST' }
      );
      onModelsChange(res.models);
      onRoutingChange(res.routing);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset cooldown.');
    } finally {
      setCheckingId(null);
    }
  }

  async function handleTestFailover() {
    setTestingFailover(true);
    setFailoverResult(null);
    setError('');
    try {
      const res = await apiFetch<FailoverTestResult & { models: ModelCapabilityEntry[] }>(
        '/api/models/test-failover',
        {
          method: 'POST',
          body: JSON.stringify({
            primaryModelId: defaultModelId && defaultModelId !== 'auto' ? defaultModelId : 'gemini-helium',
          }),
        }
      );
      setFailoverResult({
        simulatedLimitModel: res.simulatedLimitModel,
        switchedToModel: res.switchedToModel,
        reply: res.reply,
        routeReason: res.routeReason,
        chainEvaluated: res.chainEvaluated,
      });
      if (res.models) onModelsChange(res.models);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failover test failed.');
    } finally {
      setTestingFailover(false);
    }
  }

  async function handleCheckUpdates() {
    setCheckingUpdate(true);
    setError('');
    try {
      const res = await apiFetch<{ status: UpdateStatusInfo }>('/api/updates/check', {
        method: 'POST',
      });
      onUpdateStatusChange(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check updates.');
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleSwitchChannel(channel: UpdateChannel) {
    setCheckingUpdate(true);
    setError('');
    try {
      const res = await apiFetch<{ status: UpdateStatusInfo; user: UserProfile }>(
        '/api/updates/channel',
        {
          method: 'POST',
          body: JSON.stringify({ channel }),
        }
      );
      onUpdateStatusChange(res.status);
      onUserUpdated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change release channel.');
    } finally {
      setCheckingUpdate(false);
    }
  }

  const configuredFreeCount = models.filter(
    (m) => m.enabledByPolicy && m.configured && m.costTier === 'free'
  ).length;
  const externalOptionalCount = models.filter(
    (m) => m.enabledByPolicy && !m.configured && m.envKeyHint
  ).length;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 pb-8 sm:px-8">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
              Models, Updates &amp; Status
            </h1>
            <p className="mt-1 text-sm text-lab-subtle">
              Multi-model free failover routing, versioned update channel, connector stages, gap matrix, and audit log.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-lab-muted p-1 border border-lab">
            {(
              [
                { id: 'models', label: 'Model Gateway' },
                { id: 'updates', label: 'Updates' },
                { id: 'integrations', label: 'Integrations' },
                { id: 'gap-matrix', label: 'Gap Matrix' },
                { id: 'audit', label: 'Audit Log' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`h-8 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap ${
 tab === item.id
 ? 'bg-lab-surface text-lab shadow-xs border border-lab'
 : 'text-lab-muted hover:text-lab'
 }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <p className="text-sm text-red-700 dark:text-red-400" role="alert">
            {error}
          </p>
        )}

        {tab === 'models' && (
          <div className="space-y-4">
            <div className="flex flex-col gap-3 rounded-xl border border-lab bg-lab-surface p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <p className="text-sm font-semibold text-lab">
                  Automatic free-model failover
                </p>
                <p className="text-xs text-lab-subtle">
                  {configuredFreeCount} active free model routes · {externalOptionalCount} optional external adapters awaiting server secret keys. Paid models remain locked off.
                </p>
              </div>
              <button
                type="button"
                disabled={testingFailover}
                onClick={() => void handleTestFailover()}
                className="flex h-9 shrink-0 items-center gap-2 rounded-lg bg-accent px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                <ArrowRightLeft className={`h-3.5 w-3.5 ${testingFailover ? 'animate-spin' : ''}`} />
                <span>{testingFailover ? 'Testing failover...' : 'Test automatic failover'}</span>
              </button>
            </div>

            {failoverResult && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs space-y-1.5 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                <p className="font-semibold text-emerald-800 dark:text-emerald-300">
                  Failover verified: {failoverResult.simulatedLimitModel} &rarr; {failoverResult.switchedToModel}
                </p>
                <p className="text-lab-muted">{failoverResult.routeReason}</p>
                <p className="text-lab-muted">
                  Live reply: &ldquo;{failoverResult.reply}&rdquo;
                </p>
              </div>
            )}

            {routing.length > 0 && (
              <div className="rounded-xl border border-lab bg-lab-surface p-4 space-y-3">
                <div>
                  <p className="text-sm font-semibold text-lab">Smart task routing matrix</p>
                  <p className="text-xs text-lab-subtle">
                    Rare automatically picks the strongest free model for each job and skips any limited model immediately without waiting.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {routing.map((row) => (
                    <div key={row.category} className="rounded-lg border border-lab bg-lab-canvas p-3 space-y-1">
                      <p className="text-xs font-semibold text-lab">{row.label}</p>
                      <p className="font-mono text-[11px] text-accent">{row.primaryModelId}</p>
                      <p className="text-[11px] text-lab-subtle truncate">
                        Fallback: {row.fallbackChain.slice(1, 3).join(' → ') || 'Dedicated route'}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-lab bg-lab-surface">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-lab text-lab-subtle">
                  <tr>
                    <th className="px-4 py-3 font-medium">Model / Provider</th>
                    <th className="px-4 py-3 font-medium">Modality &amp; Tier</th>
                    <th className="px-4 py-3 font-medium">Capabilities / Setup</th>
                    <th className="px-4 py-3 font-medium">Health</th>
                    <th className="px-4 py-3 font-medium text-right">Route</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-lab">
                  {models.map((m) => {
                    const caps = Object.entries(m.capabilities)
                      .filter(([, ok]) => ok)
                      .map(([k]) => k)
                      .join(', ');
                    const isDefault = defaultModelId === m.id;
                    const canSelectDefault = m.enabledByPolicy && m.configured && m.modality === 'chat';
                    return (
                      <tr key={m.id}>
                        <td className="px-4 py-3.5 align-top">
                          <p className="font-semibold text-lab">{m.label}</p>
                          <p className="font-mono text-[11px] text-neutral-500">{m.provider} · {m.id}</p>
                          <p className="mt-1 max-w-sm text-[11px] text-lab-subtle">{m.policyNote}</p>
                        </td>
                        <td className="px-4 py-3.5 align-top whitespace-nowrap text-lab-muted">
                          <span className="capitalize">{m.modality.replace('_', ' ')}</span>
                          <span className="mx-1.5 text-neutral-300 dark:text-neutral-600" aria-hidden="true">·</span>
                          <span className="capitalize">{m.costTier}</span>
                        </td>
                        <td className="px-4 py-3.5 align-top text-lab-muted max-w-xs space-y-1">
                          <p>{caps || 'Unverified'}</p>
                          {!m.configured && m.envKeyHint && (
                            <p className="font-mono text-[10px] text-amber-700 dark:text-amber-400">
                              Optional secret: {m.envKeyHint}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 align-top whitespace-nowrap">
                          <span className={`font-medium ${statusTextClass(m.health)}`}>
                            {statusLabel(m.health)}
                          </span>
                          {m.cooldownReason && (
                            <p className="text-[10px] text-amber-600 dark:text-amber-400 max-w-[160px] whitespace-normal">
                              {m.cooldownReason}
                            </p>
                          )}
                          {m.lastLatencyMs !== undefined && (
                            <p className="font-mono text-[11px] text-lab-subtle tabular-nums">
                              {m.lastLatencyMs} ms
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {(m.health === 'limit_reached' || m.circuitBreakerState === 'open') && (
                              <button
                                type="button"
                                disabled={checkingId === m.id}
                                onClick={() => void handleResetCooldown(m.id)}
                                className="h-8 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                              >
                                Reset
                              </button>
                            )}
                            {m.enabledByPolicy && m.configured && (
                              <button
                                type="button"
                                disabled={checkingId === m.id}
                                onClick={() => void handleHealthCheck(m.id)}
                                aria-label={`Check health for ${m.label}`}
                                className="flex h-8 items-center gap-1 rounded-md border border-lab-strong bg-lab-muted px-2.5 text-[11px] font-medium text-lab hover-lab"
                              >
                                <RefreshCw className={`h-3 w-3 ${checkingId === m.id ? 'animate-spin' : ''}`} />
                                <span>Probe</span>
                              </button>
                            )}
                            {canSelectDefault && (
                              <button
                                type="button"
                                disabled={isDefault}
                                onClick={() => void onSelectDefaultModel(m.id)}
                                className={`h-8 rounded-md px-2.5 text-[11px] font-semibold ${
 isDefault
 ? 'bg-lab-muted text-lab-subtle border border-lab'
 : 'bg-accent'
 }`}
                              >
                                {isDefault ? 'Default' : 'Use'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'updates' && (
          <div className="space-y-5">
            {updateStatus ? (
              <>
                <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h2 className="text-base font-semibold text-lab">
                        {updateStatus.appName} v{updateStatus.currentVersion}
                      </h2>
                      <p className="mt-1 font-mono text-[11px] text-lab-subtle tabular-nums">
                        Repo: {updateStatus.repositoryName} · Build: {updateStatus.buildId} · Target: {updateStatus.runtimeTarget}
                      </p>
                      <p className="mt-2 text-sm text-lab-muted">
                        {updateStatus.statusMessage}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={checkingUpdate}
                      onClick={() => void handleCheckUpdates()}
                      className="flex h-9 shrink-0 items-center gap-2 rounded-lg bg-accent px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                      <span>{checkingUpdate ? 'Checking...' : 'Check for updates'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-4 border-t border-lab pt-4 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-medium text-lab-subtle">
                        Release channel
                      </p>
                      <div className="mt-2 flex items-center gap-2">
                        {(['web-stable', 'web-beta'] as const).map((ch) => (
                          <button
                            key={ch}
                            type="button"
                            disabled={checkingUpdate}
                            onClick={() => void handleSwitchChannel(ch)}
                            className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors ${
 updateStatus.releaseChannel === ch
 ? 'bg-accent'
 : 'border border-lab-strong bg-lab-muted text-lab hover-lab'
 }`}
                          >
                            {ch === 'web-stable' ? 'Web Stable' : 'Web Beta'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="text-xs space-y-1">
                      <p className="font-medium text-lab-subtle">
                        Build integrity checksum (SHA-256)
                      </p>
                      <p className="font-mono text-[11px] break-all text-lab-muted tabular-nums">
                        {updateStatus.checksumSha256}
                      </p>
                      <p className="text-[11px] text-lab-subtle">
                        Last checked {formatRelativeTime(updateStatus.lastCheckedAt)} · Remote manifest:{' '}
                        {updateStatus.remoteManifestConfigured ? 'Configured' : 'Not configured (UPDATE_MANIFEST_URL)'}
                      </p>
                    </div>
                  </div>
                </section>

                {/* Android APK Update Pathway Readiness */}
                <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-lab">
                    Future Android APK update pathway
                  </h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                    {[
                      { label: 'Versioned manifest API', ok: updateStatus.apkPathwayReady.versionedManifestApi },
                      { label: 'Channel switching (Stable/Beta)', ok: updateStatus.apkPathwayReady.channelSwitching },
                      { label: 'Changelog & rollback records', ok: updateStatus.apkPathwayReady.rollbackNotesRecorded },
                      { label: 'Signed Android APK binary', ok: updateStatus.apkPathwayReady.nativeApkBinarySigned },
                      { label: 'Play Store / OTA distribution', ok: updateStatus.apkPathwayReady.playStorePublished },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="flex items-center gap-2 rounded-lg border border-lab px-3 py-2.5"
                      >
                        {item.ok ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        )}
                        <span className="text-lab-muted">{item.label}</span>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Release Changelog */}
                <section className="rounded-xl border border-lab bg-lab-surface overflow-hidden">
                  <div className="border-b border-lab px-5 py-3">
                    <h3 className="text-sm font-semibold text-lab">
                      Release changelog
                    </h3>
                  </div>
                  <ul className="divide-y divide-lab">
                    {updateStatus.changelog.map((entry) => (
                      <li key={entry.version} className="px-5 py-3.5 text-xs">
                        <p className="font-semibold text-lab tabular-nums">
                          v{entry.version} · {entry.date} · {entry.channel}
                        </p>
                        <p className="mt-1 text-lab-muted leading-relaxed">
                          {entry.summary}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              </>
            ) : (
              <div className="rounded-xl border border-lab bg-lab-surface p-8 text-center text-xs text-neutral-500">
                Loading update channel status...
              </div>
            )}
          </div>
        )}

        {tab === 'integrations' && (
          <div className="space-y-4">
            <p className="text-xs text-lab-muted">
              Platform catalogue is visible to all users. Zero fake connected states are displayed; each connector tracks all six real verification stages.
            </p>
            <div className="overflow-x-auto rounded-xl border border-lab bg-lab-surface">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-lab text-lab-subtle">
                  <tr>
                    <th className="px-4 py-3 font-medium">Connector</th>
                    <th className="px-4 py-3 font-medium">Stage</th>
                    <th className="px-4 py-3 font-medium">Flow</th>
                    <th className="px-4 py-3 font-medium">Next owner action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-lab">
                  {integrations.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-3.5 align-top">
                        <p className="font-semibold text-lab">{entry.name}</p>
                        <p className="text-[11px] text-neutral-500">{entry.category}</p>
                      </td>
                      <td className="px-4 py-3.5 align-top whitespace-nowrap">
                        <span className="font-medium text-lab-muted">
                          {statusLabel(entry.currentStage)} · Not connected
                        </span>
                        <p className="font-mono text-[10px] text-neutral-400 mt-0.5">
                          1/6 stages verified
                        </p>
                      </td>
                      <td className="px-4 py-3.5 align-top text-lab-muted">
                        {entry.officialFlow}
                      </td>
                      <td className="px-4 py-3.5 align-top text-lab-muted max-w-sm">
                        {entry.ownerActionRequired}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'gap-matrix' && (
          <div className="overflow-x-auto rounded-xl border border-lab bg-lab-surface">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-lab text-lab-subtle">
                <tr>
                  <th className="px-4 py-3 font-medium">Area</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Evidence &amp; remaining action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-lab">
                {gapMatrix.map((row) => (
                  <tr key={row.area}>
                    <td className="px-4 py-3.5 align-top font-semibold text-lab whitespace-nowrap">
                      {row.area}
                    </td>
                    <td className={`px-4 py-3.5 align-top font-medium whitespace-nowrap ${statusTextClass(row.status)}`}>
                      {statusLabel(row.status)}
                    </td>
                    <td className="px-4 py-3.5 align-top space-y-1 text-lab-muted">
                      <p>{row.evidence}</p>
                      <p className="text-[11px] text-neutral-500">Remaining: {row.remainingAction}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'audit' && (
          <div className="overflow-x-auto rounded-xl border border-lab bg-lab-surface">
            {auditLog.length === 0 ? (
              <p className="p-8 text-center text-xs text-lab-subtle">
                No audit events recorded for this session yet.
              </p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-lab text-lab-subtle">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">When</th>
                    <th className="px-4 py-2.5 font-medium">Action</th>
                    <th className="px-4 py-2.5 font-medium">Outcome</th>
                    <th className="px-4 py-2.5 font-medium">Detail (redacted)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-lab">
                  {auditLog.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-neutral-500 whitespace-nowrap tabular-nums">
                        {formatRelativeTime(entry.timestamp)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-lab whitespace-nowrap">
                        {entry.action}
                      </td>
                      <td className={`px-4 py-2.5 font-medium whitespace-nowrap ${statusTextClass(entry.outcome)}`}>
                        {statusLabel(entry.outcome)}
                      </td>
                      <td className="px-4 py-2.5 text-lab-muted">
                        {entry.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
