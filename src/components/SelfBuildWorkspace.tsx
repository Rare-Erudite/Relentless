import { useEffect, useState, type FormEvent } from 'react';
import { Activity, ArrowRight, CheckCircle2, FolderCode, GitBranch, RotateCcw, ShieldCheck, Stethoscope, Wrench } from 'lucide-react';
import type { MissionRun, SelfBuildProposal } from '../types.ts';
import { apiFetch, formatRelativeTime, statusLabel, statusTextClass } from '../lib/api.ts';

interface DiagnosticIssue {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  category: string;
  title: string;
  detail: string;
  autoRepairable: boolean;
  recommendedAction: string;
}

interface SelfAwarenessSnapshot {
  workspaces: Array<{ name: string; description: string }>;
  routeCount: number;
  models: {
    configuredFreeChat: number;
    healthy: string[];
    degraded: Array<{ id: string; health: string; reason?: string }>;
  };
  plugins: { totalCatalog: number; connectedCount: number };
  issues: DiagnosticIssue[];
}

interface CodebaseFileSummary {
  path: string;
  sizeBytes: number;
  lines: number;
  sha256: string;
}

interface SelfBuildWorkspaceProps {
  proposals: SelfBuildProposal[];
  onProposalsChange: (proposals: SelfBuildProposal[]) => void;
  missions?: MissionRun[];
  onOpenMission?: (missionId: string) => void;
}

export function SelfBuildWorkspace({
  proposals,
  onProposalsChange,
  missions = [],
  onOpenMission,
}: SelfBuildWorkspaceProps) {
  const [gap, setGap] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [codebaseOpen, setCodebaseOpen] = useState(false);
  const [codebaseFiles, setCodebaseFiles] = useState<CodebaseFileSummary[]>([]);
  const [codebaseBusy, setCodebaseBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<SelfAwarenessSnapshot | null>(null);
  const [issues, setIssues] = useState<DiagnosticIssue[]>([]);
  const [diagBusy, setDiagBusy] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [diagMsg, setDiagMsg] = useState('');

  useEffect(() => {
    void apiFetch<{ snapshot: SelfAwarenessSnapshot }>('/api/self-awareness/snapshot')
      .then((res) => {
        setSnapshot(res.snapshot);
        setIssues(res.snapshot.issues || []);
      })
      .catch(() => {});
  }, []);

  async function handleRunDiagnostics() {
    setDiagBusy(true);
    setError('');
    setDiagMsg('');
    try {
      const [snapRes, diagRes] = await Promise.all([
        apiFetch<{ snapshot: SelfAwarenessSnapshot }>('/api/self-awareness/snapshot'),
        apiFetch<{ issues: DiagnosticIssue[]; typeCheck?: { ok: boolean; errors: string[] } }>(
          '/api/self-awareness/diagnostics?deep=true'
        ),
      ]);
      setSnapshot(snapRes.snapshot);
      setIssues(diagRes.issues || []);
      setDiagMsg(
        diagRes.issues.length === 0
          ? 'All diagnostics passed — models, TypeScript, and tasks are healthy.'
          : `Detected ${diagRes.issues.length} issue(s). Run Auto-repair to resolve transient issues or draft code fixes.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Diagnostics failed.');
    } finally {
      setDiagBusy(false);
    }
  }

  async function handleAutoRepair() {
    setRepairBusy(true);
    setError('');
    setDiagMsg('');
    try {
      const res = await apiFetch<{
        repaired: Array<{ id: string; action: string; outcome: string }>;
        remaining: DiagnosticIssue[];
        proposal?: SelfBuildProposal;
      }>('/api/self-awareness/repair', {
        method: 'POST',
        body: JSON.stringify({ proposeCodeFix: true }),
      });
      setIssues(res.remaining || []);
      if (res.proposal) {
        onProposalsChange([res.proposal, ...proposals]);
      }
      const snapRes = await apiFetch<{ snapshot: SelfAwarenessSnapshot }>('/api/self-awareness/snapshot').catch(() => null);
      if (snapRes?.snapshot) setSnapshot(snapRes.snapshot);
      setDiagMsg(
        res.repaired.length > 0
          ? `Repaired ${res.repaired.length} issue(s): ${res.repaired.map((r) => `${r.action} (${r.outcome})`).join(' · ')}${res.proposal ? ` · Drafted proposal ${res.proposal.id}` : ''}`
          : res.proposal
            ? `Drafted Self-Build repair proposal ${res.proposal.id} for unresolved issues.`
            : 'No auto-repairable issues detected right now.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Auto-repair failed.');
    } finally {
      setRepairBusy(false);
    }
  }

  const selfBuildMissions = missions.filter((m) =>
    m.nodes.some((n) => n.department === 'self_development' || n.toolType === 'self_build')
  );

  async function toggleCodebaseBrowser() {
    const next = !codebaseOpen;
    setCodebaseOpen(next);
    if (next && codebaseFiles.length === 0) {
      setCodebaseBusy(true);
      try {
        const res = await apiFetch<{ files: CodebaseFileSummary[] }>('/api/self-build/codebase');
        setCodebaseFiles(res.files || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not scan live codebase.');
      } finally {
        setCodebaseBusy(false);
      }
    }
  }

  async function handlePropose(e: FormEvent) {
    e.preventDefault();
    if (gap.trim().length < 6 || busy) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{
        proposal: SelfBuildProposal;
        filesInspected?: string[];
        stagedFileCount?: number;
        modelUsed?: string;
      }>('/api/self-build/propose', {
        method: 'POST',
        body: JSON.stringify({ gapIdentified: gap.trim() }),
      });
      setGap('');
      onProposalsChange([res.proposal, ...proposals]);
      setFeedback(
        `Drafted on ${res.proposal.branchName} (${res.filesInspected?.length ?? 0} live file(s) inspected, ${res.stagedFileCount ?? 0} staged file(s), model: ${res.modelUsed || 'auto'}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Proposal generation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function updateStatus(id: string, status: SelfBuildProposal['status']) {
    setError('');
    setFeedback('');
    setActionBusyId(id);
    try {
      const res = await apiFetch<{ proposal: SelfBuildProposal }>(`/api/self-build/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      onProposalsChange(proposals.map((p) => (p.id === id ? res.proposal : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update proposal.');
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleApply(id: string) {
    setError('');
    setFeedback('');
    setActionBusyId(id);
    try {
      const res = await apiFetch<{ proposal: SelfBuildProposal; ok: boolean; message: string }>(`/api/self-build/${id}/apply`, {
        method: 'POST',
      });
      onProposalsChange(proposals.map((p) => (p.id === id ? res.proposal : p)));
      setFeedback(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Apply failed.');
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleRollback(id: string) {
    setError('');
    setFeedback('');
    setActionBusyId(id);
    try {
      const res = await apiFetch<{ proposal: SelfBuildProposal; ok: boolean; message: string }>(`/api/self-build/${id}/rollback`, {
        method: 'POST',
      });
      onProposalsChange(proposals.map((p) => (p.id === id ? res.proposal : p)));
      setFeedback(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setActionBusyId(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 pb-8 sm:px-8">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
              Self-Build &amp; Updates
            </h1>
            <p className="mt-1 text-sm text-lab-subtle">
              Inspect RARE&apos;s live source tree, draft isolated branch proposals with real diffs, validate with TypeScript, and safely apply or roll back.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void toggleCodebaseBrowser()}
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border border-lab-strong bg-lab-surface px-3.5 text-xs font-semibold text-lab hover-lab whitespace-nowrap"
          >
            <FolderCode className="h-4 w-4 text-accent" />
            <span>{codebaseOpen ? 'Hide live codebase' : 'Inspect live codebase'}</span>
          </button>
        </div>

        {/* Live Self-Awareness, Diagnostics & Auto-Repair */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Activity className="h-4 w-4 text-accent mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-lab">Live self-awareness &amp; auto-repair</h2>
                <p className="mt-0.5 text-xs text-lab-subtle">
                  Dynamically tracks every workspace, API route, plugin, and model so Rare can spot, diagnose, and repair issues.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={diagBusy}
                onClick={() => void handleRunDiagnostics()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-semibold text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
              >
                <Stethoscope className="h-3.5 w-3.5" />
                <span>{diagBusy ? 'Checking...' : 'Diagnose now'}</span>
              </button>
              <button
                type="button"
                disabled={repairBusy}
                onClick={() => void handleAutoRepair()}
                className="bg-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                <Wrench className="h-3.5 w-3.5" />
                <span>{repairBusy ? 'Repairing...' : 'Auto-repair'}</span>
              </button>
            </div>
          </div>

          {snapshot && (
            <div className="grid grid-cols-2 gap-3 border-y border-lab py-3 sm:grid-cols-4">
              <div>
                <p className="font-mono text-base font-semibold text-lab">{snapshot.workspaces.length}</p>
                <p className="text-[11px] text-lab-subtle">Discovered workspaces</p>
              </div>
              <div>
                <p className="font-mono text-base font-semibold text-lab">{snapshot.routeCount}</p>
                <p className="text-[11px] text-lab-subtle">Live API routes</p>
              </div>
              <div>
                <p className="font-mono text-base font-semibold text-lab">
                  {snapshot.models.healthy.length}/{snapshot.models.configuredFreeChat}
                </p>
                <p className="text-[11px] text-lab-subtle">Healthy free models</p>
              </div>
              <div>
                <p className="font-mono text-base font-semibold text-lab">
                  {snapshot.plugins.connectedCount}/{snapshot.plugins.totalCatalog}
                </p>
                <p className="text-[11px] text-lab-subtle">Plugins connected</p>
              </div>
            </div>
          )}

          {issues.length > 0 && (
            <div className="space-y-2">
              {issues.map((issue) => (
                <div key={issue.id} className="rounded-lg border border-lab bg-lab-muted px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-lab">{issue.title}</span>
                    <span className="font-mono uppercase text-[10px] text-amber-600 dark:text-amber-400">
                      {issue.severity}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-lab-subtle">{issue.detail}</p>
                </div>
              ))}
            </div>
          )}

          {diagMsg && <p className="text-xs font-medium text-accent">{diagMsg}</p>}
        </section>

        {/* Live Self-Development Mission Activity */}
        {selfBuildMissions.length > 0 && (
          <section className="rounded-xl border border-accent/35 bg-lab-surface p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-lab">Live Self-Build Agent Activity</h2>
              <span className="font-mono text-[11px] text-lab-subtle tabular-nums">{selfBuildMissions.length} mission(s)</span>
            </div>
            <div className="space-y-2">
              {selfBuildMissions.slice(0, 3).map((m) => {
                const sbNodes = m.nodes.filter((n) => n.department === 'self_development' || n.toolType === 'self_build');
                return (
                  <div key={m.id} className="rounded-lg bg-lab-muted p-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-medium text-lab truncate">{m.objective}</p>
                      {onOpenMission && (
                        <button
                          type="button"
                          onClick={() => onOpenMission(m.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
                        >
                          <span>Inspect DAG</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    {sbNodes.map((n) => (
                      <div key={n.id} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-lab-muted truncate">
                          <span className="font-semibold text-lab">{n.agentName}</span> · {n.title}
                        </span>
                        <span className="font-mono uppercase text-[10px] text-accent">{n.status}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Collapsible Live Codebase Index */}
        {codebaseOpen && (
          <section className="rounded-xl border border-lab bg-lab-surface p-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-lab">Live Repository Source Files</p>
              <span className="font-mono text-[11px] text-lab-subtle tabular-nums">
                {codebaseBusy ? 'Scanning...' : `${codebaseFiles.length} file(s)`}
              </span>
            </div>
            <div className="max-h-60 overflow-y-auto rounded-lg border border-lab">
              <table className="w-full text-left text-[11px]">
                <thead className="sticky top-0 border-b border-lab bg-lab-shell text-lab-subtle">
                  <tr>
                    <th className="px-3 py-2 font-medium">Path</th>
                    <th className="px-3 py-2 font-medium text-right">Lines</th>
                    <th className="px-3 py-2 font-medium text-right">SHA-256</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-lab font-mono">
                  {codebaseFiles.map((f) => (
                    <tr key={f.path}>
                      <td className="px-3 py-1.5 text-lab">{f.path}</td>
                      <td className="px-3 py-1.5 text-right text-lab-muted tabular-nums">{f.lines}</td>
                      <td className="px-3 py-1.5 text-right text-lab-subtle">{f.sha256}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <form onSubmit={handlePropose} className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={gap}
            onChange={(e) => setGap(e.target.value)}
            placeholder="Describe a self-build upgrade (e.g., Add CSV-to-Markdown table converter inside Documents)"
            className="h-11 flex-1 rounded-xl border border-lab-strong bg-lab-surface px-4 text-sm outline-none focus-accent"
          />
          <button
            type="submit"
            disabled={busy || gap.trim().length < 6}
            className="h-11 shrink-0 rounded-xl bg-accent px-5 text-sm font-semibold disabled:opacity-50 whitespace-nowrap"
          >
            {busy ? 'Inspecting & drafting...' : 'Draft proposal'}
          </button>
        </form>

        {feedback && (
          <p className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{feedback}</span>
          </p>
        )}

        {error && (
          <p className="text-sm text-red-700 dark:text-red-400" role="alert">
            {error}
          </p>
        )}

        {proposals.length === 0 ? (
          <div className="rounded-xl border border-lab bg-lab-surface p-10 text-center text-sm text-neutral-500 dark:text-neutral-400">
            No isolated branch proposals yet. Describe a capability gap above to inspect live files and stage a reviewable update.
          </div>
        ) : (
          <div className="space-y-4">
            {proposals.map((p) => {
              const rowBusy = actionBusyId === p.id;
              return (
                <article
                  key={p.id}
                  className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-lab flex items-center gap-2">
                        <GitBranch className="h-4 w-4 text-accent shrink-0" />
                        <span>{p.title}</span>
                      </h2>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-lab-subtle">
                        <span className={`font-medium ${statusTextClass(p.status)}`}>
                          {statusLabel(p.status)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{p.branchName}</span>
                        <span aria-hidden="true">·</span>
                        <span>Risk: {p.riskLevel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatRelativeTime(p.updatedAt)}</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {p.status === 'draft' && (
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void updateStatus(p.id, 'reviewed')}
                          className="h-8 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-medium text-lab hover-lab disabled:opacity-50"
                        >
                          Mark reviewed
                        </button>
                      )}
                      {(p.status === 'draft' || p.status === 'reviewed') && (
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void handleApply(p.id)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold disabled:opacity-50"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>{rowBusy ? 'Checking...' : 'Apply & Type-Check'}</span>
                        </button>
                      )}
                      {p.status === 'approved' && (
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void handleRollback(p.id)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-medium text-amber-700 hover:bg-amber-500/10 dark:text-amber-400 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Rollback snapshot</span>
                        </button>
                      )}
                      {p.status !== 'rejected' && p.status !== 'rolled_back' && (
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void updateStatus(p.id, 'rejected')}
                          className="h-8 rounded-lg px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:text-red-400 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-sm leading-relaxed text-lab-muted">
                    {p.proposedDesign}
                  </p>

                  {p.reviewNote && (
                    <p className="rounded-lg bg-lab-muted px-3 py-2 text-xs text-lab-muted">
                      {p.reviewNote}
                    </p>
                  )}

                  {p.filesTouched.length > 0 && (
                    <p className="text-xs text-lab-subtle font-mono">
                      Files: {p.filesTouched.join(', ')}
                    </p>
                  )}

                  {p.diffPreview && (
                    <pre className="overflow-x-auto rounded-lg border border-lab bg-neutral-950 p-4 font-mono text-xs leading-relaxed text-neutral-100">
                      {p.diffPreview}
                    </pre>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
