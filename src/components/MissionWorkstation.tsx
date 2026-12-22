import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  Download,
  ExternalLink,
  GitBranch,
  Pause,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AgentDefinition,
  MemoryCategory,
  MemoryEntry,
  MissionRun,
  TestSuiteRun,
  WorkspaceId,
} from '../types.ts';
import { apiFetch, formatRelativeTime } from '../lib/api.ts';

interface MissionPanelProps {
  missions: MissionRun[];
  selectedMissionId: string | null;
  onSelectMission: (id: string | null) => void;
  onMissionsChange: (missions: MissionRun[]) => void;
  onRefreshData: () => void;
  onOpenWorkspace: (ws: WorkspaceId) => void;
}

export function AutonomousMissionsPanel({
  missions,
  selectedMissionId,
  onSelectMission,
  onMissionsChange,
  onRefreshData,
  onOpenWorkspace,
}: MissionPanelProps) {
  const [objective, setObjective] = useState('');
  const [redirectText, setRedirectText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const selected = missions.find((m) => m.id === selectedMissionId) || missions[0] || null;

  useEffect(() => {
    const hasRunning = missions.some((m) => ['queued', 'planning', 'running'].includes(m.status));
    if (!hasRunning) return;
    const timer = window.setInterval(() => {
      void apiFetch<{ missions: MissionRun[] }>('/api/missions')
        .then((res) => {
          onMissionsChange(res.missions);
          const stillRunning = res.missions.some((m) => ['queued', 'planning', 'running'].includes(m.status));
          if (!stillRunning) onRefreshData();
        })
        .catch(() => {});
    }, 1400);
    return () => window.clearInterval(timer);
  }, [missions, onMissionsChange, onRefreshData]);

  function replaceMission(updated: MissionRun) {
    const exists = missions.some((m) => m.id === updated.id);
    onMissionsChange(
      exists ? missions.map((m) => (m.id === updated.id ? updated : m)) : [updated, ...missions]
    );
    onSelectMission(updated.id);
  }

  async function handleLaunch(e: FormEvent) {
    e.preventDefault();
    if (objective.trim().length < 3 || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ mission: MissionRun }>('/api/missions', {
        method: 'POST',
        body: JSON.stringify({ objective: objective.trim(), useAiPlanner: true }),
      });
      setObjective('');
      replaceMission(res.mission);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not launch autonomous mission.');
    } finally {
      setBusy(false);
    }
  }

  async function missionControl(id: string, action: 'pause' | 'resume' | 'cancel') {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ mission: MissionRun }>(`/api/missions/${id}/${action}`, { method: 'POST' });
      replaceMission(res.mission);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRedirect(e: FormEvent, id: string) {
    e.preventDefault();
    if (redirectText.trim().length < 3 || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ mission: MissionRun }>(`/api/missions/${id}/redirect`, {
        method: 'POST',
        body: JSON.stringify({ instruction: redirectText.trim() }),
      });
      setRedirectText('');
      replaceMission(res.mission);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not redirect mission.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproval(id: string, decision: 'approved' | 'rejected') {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ mission: MissionRun }>(`/api/missions/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      replaceMission(res.mission);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval update failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await apiFetch(`/api/missions/${id}`, { method: 'DELETE' });
      const next = missions.filter((m) => m.id !== id);
      onMissionsChange(next);
      if (selectedMissionId === id) onSelectMission(next[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleLaunch} className="flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          placeholder="Give RARE an outcome (e.g., Research Q4 AI trends, generate CSV metrics, PDF report, and slide deck)"
          className="h-11 flex-1 rounded-xl border border-lab-strong bg-lab-surface px-4 text-sm text-lab outline-none focus-accent"
        />
        <button
          type="submit"
          disabled={busy || objective.trim().length < 3}
          className="bg-accent h-11 shrink-0 rounded-xl px-5 text-sm font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          {busy ? 'Dispatching...' : 'Launch mission'}
        </button>
      </form>

      {error && (
        <p className="text-sm text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left column: Mission Runs */}
        <div className="lg:col-span-5 rounded-xl border border-lab bg-lab-surface overflow-hidden">
          <div className="flex items-center justify-between border-b border-lab px-4 py-3 text-xs font-medium text-lab-subtle">
            <span>Orchestrated missions</span>
            <span className="font-mono tabular-nums">{missions.length} run(s)</span>
          </div>
          {missions.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium text-lab">No autonomous missions yet.</p>
              <p className="mt-1 text-xs text-lab-subtle">
                Describe an outcome above; RARE will determine the specialist team, dependency DAG, and parallel batches automatically.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-lab max-h-[620px] overflow-y-auto">
              {missions.map((m) => {
                const done = m.nodes.filter((n) => n.status === 'succeeded').length;
                const isSel = selected?.id === m.id;
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => onSelectMission(m.id)}
                      className={`w-full px-4 py-3 text-left transition-colors ${isSel ? 'bg-accent-soft' : 'hover-lab'}`}
                    >
                      <p className="truncate text-sm font-medium text-lab">{m.objective}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-lab-subtle font-mono tabular-nums">
                        <span className="capitalize text-accent font-sans font-semibold">
                          {m.status.replace(/_/g, ' ')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{m.complexity.replace('_', ' ')}</span>
                        <span aria-hidden="true">·</span>
                        <span>{done}/{m.nodes.length} nodes</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">{formatRelativeTime(m.updatedAt)}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right column: Selected Mission DAG, Agents, Bus & QA */}
        <div className="lg:col-span-7 space-y-4">
          {!selected ? (
            <div className="rounded-xl border border-lab bg-lab-surface p-8 text-center text-sm text-lab-subtle">
              Select a mission to inspect its DAG execution plan, parallel batches, collaboration feed, and QA report.
            </div>
          ) : (
            <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-semibold text-lab">{selected.objective}</h2>
                  <p className="mt-1 text-xs text-lab-muted">{selected.teamStrategy.summary}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums text-lab-subtle">
                    <span>{selected.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{selected.memoryIdsUsed.length} memories loaded</span>
                    <span aria-hidden="true">·</span>
                    <span>{selected.parallelBatches.filter((b) => b.length > 1).length} parallel batch(es)</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete(selected.id)}
                  aria-label="Delete mission"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-lab-subtle hover:text-red-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>

              {/* Approval gate banner */}
              {selected.status === 'waiting_for_approval' && selected.approvalRequired && (
                <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 space-y-2">
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                    Safety Approval Required ({selected.approvalRequired.riskLevel} risk)
                  </p>
                  <p className="text-xs text-lab">{selected.approvalRequired.reason}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApproval(selected.id, 'approved')}
                      className="bg-accent h-8 rounded-lg px-3 text-xs font-semibold"
                    >
                      Approve &amp; execute
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApproval(selected.id, 'rejected')}
                      className="h-8 rounded-lg border border-lab px-3 text-xs font-medium text-lab-muted hover-lab"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}

              {/* Live interactive controls */}
              <div className="flex flex-wrap items-center gap-2 border-y border-lab py-3">
                {['queued', 'planning', 'running'].includes(selected.status) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void missionControl(selected.id, 'pause')}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-medium text-lab hover-lab"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    <span>Pause</span>
                  </button>
                )}
                {selected.status === 'paused' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void missionControl(selected.id, 'resume')}
                    className="bg-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Resume checkpoint</span>
                  </button>
                )}
                {!['succeeded', 'cancelled', 'failed'].includes(selected.status) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void missionControl(selected.id, 'cancel')}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-lab px-3 text-xs font-medium text-red-600 hover:bg-red-500/10"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>Cancel</span>
                  </button>
                )}
                <form onSubmit={(e) => void handleRedirect(e, selected.id)} className="flex flex-1 min-w-[210px] gap-1.5">
                  <input
                    type="text"
                    value={redirectText}
                    onChange={(e) => setRedirectText(e.target.value)}
                    placeholder="Redirect mid-flight (inject adjustment)..."
                    className="h-8 flex-1 rounded-lg border border-lab bg-lab-canvas px-2.5 text-xs text-lab outline-none focus-accent"
                  />
                  <button
                    type="submit"
                    disabled={busy || redirectText.trim().length < 3}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab-strong bg-lab-surface px-2.5 text-xs font-medium text-lab hover-lab disabled:opacity-40"
                  >
                    <Send className="h-3 w-3" />
                    <span>Redirect</span>
                  </button>
                </form>
              </div>

              {/* Execution DAG Nodes & Parallel Batches */}
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold text-lab-muted">
                  <span className="flex items-center gap-1.5">
                    <GitBranch className="h-3.5 w-3.5 text-accent" />
                    Execution Dependency DAG
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {selected.parallelBatches.map((b, i) => `B${i + 1}[${b.length}]`).join(' → ')}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {selected.nodes.map((node) => (
                    <div key={node.id} className="rounded-xl border border-lab bg-lab-canvas p-3.5 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-lab">{node.title}</p>
                          <p className="mt-0.5 text-xs text-lab-subtle">
                            {node.agentName} ({node.department}) · {node.toolType}
                            {node.modelUsed ? ` · ${node.modelUsed}` : ''}
                            {node.durationMs ? ` · ${node.durationMs}ms` : ''}
                          </p>
                          {node.dependsOn.length > 0 && (
                            <p className="mt-0.5 font-mono text-[11px] text-lab-subtle">
                              Depends on: {node.dependsOn.join(', ')} · Locks: {node.writeLocks.join(', ')}
                            </p>
                          )}
                        </div>
                        <span className={`text-xs font-semibold capitalize ${
                          node.status === 'succeeded'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : node.status === 'failed'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-accent'
                        }`}>
                          {node.status} (try {node.attempts}/{node.maxAttempts})
                        </span>
                      </div>

                      {node.outputSummary && (
                        <p className="text-xs leading-relaxed text-lab-muted">{node.outputSummary}</p>
                      )}
                      {node.error && (
                        <p className="text-xs text-red-600 dark:text-red-400">{node.error}</p>
                      )}
                      {node.qaVerdict && (
                        <div className="rounded-lg border border-lab bg-lab-surface px-3 py-2 text-xs space-y-1">
                          <p className={`font-semibold ${node.qaVerdict.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                            {node.qaVerdict.reviewerName}: {node.qaVerdict.passed ? 'Verified' : 'Rejected for revision'}
                          </p>
                          <ul className="space-y-0.5 text-[11px] text-lab-subtle">
                            {node.qaVerdict.checks.map((chk) => (
                              <li key={chk.name} className="flex items-start gap-1.5">
                                {chk.passed ? (
                                  <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-500" />
                                ) : (
                                  <XCircle className="mt-0.5 h-3 w-3 shrink-0 text-red-500" />
                                )}
                                <span>
                                  <strong>{chk.name}:</strong> {chk.detail}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Produced Deliverables */}
              {selected.linkedArtifacts.length > 0 && (
                <div className="space-y-2 border-t border-lab pt-4">
                  <h3 className="text-xs font-semibold text-lab-muted">Verified Deliverables</h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {selected.linkedArtifacts.map((art) => (
                      <div key={`${art.workspace}-${art.id}`} className="flex items-center justify-between gap-2 rounded-xl border border-lab bg-lab-muted px-3 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-lab">{art.title}</p>
                          <p className="truncate text-[11px] text-lab-subtle">{art.subtitle}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {art.downloadUrl && (
                            <a href={art.downloadUrl} className="bg-accent inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-semibold">
                              <Download className="h-3 w-3" />
                              <span>{art.downloadLabel || 'File'}</span>
                            </a>
                          )}
                          {art.secondaryDownloadUrl && (
                            <a href={art.secondaryDownloadUrl} className="inline-flex h-7 items-center gap-1 rounded-md border border-lab bg-lab-surface px-2 text-[11px] font-medium text-lab hover-lab">
                              <span>{art.secondaryDownloadLabel}</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenWorkspace(art.workspace)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-lab text-lab-muted hover-lab"
                            aria-label={`Open ${art.workspace}`}
                          >
                            <ExternalLink className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Final QA Report */}
              {selected.qaReport && (
                <div className="rounded-xl border border-lab bg-lab-muted p-3.5 text-xs space-y-1">
                  <p className="font-semibold text-lab flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-accent" />
                    Final Independent QA Verdict
                  </p>
                  <p className="text-lab-muted">{selected.qaReport.summary}</p>
                </div>
              )}

              {/* Collaboration Bus */}
              <div className="border-t border-lab pt-4 space-y-2">
                <h3 className="text-xs font-semibold text-lab-muted">Inter-Agent Collaboration Bus</h3>
                <ul className="max-h-52 space-y-2 overflow-y-auto pr-1 text-xs">
                  {selected.messages.slice().reverse().map((msg) => (
                    <li key={msg.id} className="rounded-lg border border-lab/60 bg-lab-canvas px-3 py-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-lab-subtle">
                        <span className="font-semibold text-lab">
                          {msg.fromAgentName} → {msg.toAgentId}
                        </span>
                        <span className="font-mono uppercase">{msg.kind.replace('_', ' ')}</span>
                      </div>
                      <p className="mt-1 leading-relaxed text-lab-muted">{msg.content}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

interface SharedMemoryPanelProps {
  memories: MemoryEntry[];
  onMemoriesChange: (memories: MemoryEntry[]) => void;
}

const MEMORY_CATS: Array<{ id: 'all' | MemoryCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'user_memory', label: 'User' },
  { id: 'project_memory', label: 'Project' },
  { id: 'task_memory', label: 'Task' },
  { id: 'technical_knowledge', label: 'Technical' },
  { id: 'execution_history', label: 'History' },
];

export function SharedMemoryPanel({ memories, onMemoriesChange }: SharedMemoryPanelProps) {
  const [cat, setCat] = useState<'all' | MemoryCategory>('all');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [newCategory, setNewCategory] = useState<MemoryCategory>('project_memory');
  const [busy, setBusy] = useState(false);

  const visible = memories.filter((m) => cat === 'all' || m.category === cat);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !content.trim() || busy) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ memory: MemoryEntry }>('/api/memory', {
        method: 'POST',
        body: JSON.stringify({
          category: newCategory,
          key: title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'),
          title: title.trim(),
          content: content.trim(),
        }),
      });
      setTitle('');
      setContent('');
      onMemoriesChange([res.memory, ...memories.filter((m) => m.id !== res.memory.id)]);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    await apiFetch(`/api/memory/${id}`, { method: 'DELETE' });
    onMemoriesChange(memories.filter((m) => m.id !== id));
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleAdd} className="rounded-xl border border-lab bg-lab-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-lab flex items-center gap-1.5">
            <Database className="h-4 w-4 text-accent" />
            Save Persistent Context Memory
          </h2>
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as MemoryCategory)}
            className="h-8 rounded-lg border border-lab bg-lab-canvas px-2.5 text-xs text-lab"
          >
            <option value="user_memory">User Preference / Fact</option>
            <option value="project_memory">Project Constraint / Context</option>
            <option value="technical_knowledge">Technical Knowledge</option>
            <option value="task_memory">Task Memory</option>
          </select>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (e.g., Preferred API Style)"
            className="h-10 rounded-lg border border-lab bg-lab-canvas px-3 text-sm text-lab outline-none focus-accent"
          />
          <input
            type="text"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Content recalled automatically before agent tasks..."
            className="h-10 sm:col-span-2 rounded-lg border border-lab bg-lab-canvas px-3 text-sm text-lab outline-none focus-accent"
          />
        </div>
        <button
          type="submit"
          disabled={busy || !title.trim() || !content.trim()}
          className="bg-accent inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Save to Shared Memory</span>
        </button>
      </form>

      <div className="flex flex-wrap gap-1 rounded-lg border border-lab bg-lab-muted p-1 w-fit">
        {MEMORY_CATS.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setCat(c.id)}
            className={`h-8 rounded-md px-3 text-xs font-medium ${
              cat === c.id ? 'bg-lab-surface text-lab shadow-xs border border-lab' : 'text-lab-muted hover:text-lab'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="rounded-xl border border-lab bg-lab-surface p-8 text-center text-sm text-lab-subtle">
          No entries in this memory category yet. Missions automatically record execution outcomes and insights here.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {visible.map((m) => (
            <article key={m.id} className="rounded-xl border border-lab bg-lab-surface p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-lab">{m.title}</p>
                  <p className="font-mono text-[11px] text-lab-subtle">
                    {m.category} · conf {m.confidence.toFixed(2)} · src: {m.source}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete(m.id)}
                  aria-label="Delete memory"
                  className="text-lab-subtle hover:text-red-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              <p className="text-xs leading-relaxed text-lab-muted">{m.content}</p>
              {m.uncertainty && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">Uncertainty: {m.uncertainty}</p>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

interface AgentsVerificationPanelProps {
  agents: AgentDefinition[];
  testRuns: TestSuiteRun[];
  onTestRunsChange: (runs: TestSuiteRun[]) => void;
}

export function AgentsVerificationPanel({
  agents,
  testRuns,
  onTestRunsChange,
}: AgentsVerificationPanelProps) {
  const [running, setRunning] = useState(false);
  const [useLiveAi, setUseLiveAi] = useState(false);
  const [error, setError] = useState('');

  const latestRun = testRuns[0] || null;

  async function handleRunSuite() {
    setRunning(true);
    setError('');
    try {
      const res = await apiFetch<{ run: TestSuiteRun }>('/api/tests/run', {
        method: 'POST',
        body: JSON.stringify({ useLiveAi }),
      });
      onTestRunsChange([res.run, ...testRuns].slice(0, 10));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test suite run failed.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Live Tests A-L Runner */}
      <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-lab flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-accent" />
              Automated OS Verification Suite (Tests A–L)
            </h2>
            <p className="mt-1 text-xs text-lab-subtle">
              Executes real orchestration runs across all 12 behavioral scenarios without simulated or fabricated outcomes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-lab-muted">
              <input
                type="checkbox"
                checked={useLiveAi}
                onChange={(e) => setUseLiveAi(e.target.checked)}
                className="h-4 w-4 rounded border-lab accent-control"
              />
              <span>Include live AI failover call</span>
            </label>
            <button
              type="button"
              disabled={running}
              onClick={() => void handleRunSuite()}
              className="bg-accent h-10 rounded-xl px-4 text-xs font-semibold disabled:opacity-50"
            >
              {running ? 'Running Tests A–L...' : 'Run Verification Suite'}
            </button>
          </div>
        </div>

        {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

        {latestRun && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums text-lab-muted border-y border-lab py-2">
              <span>Run: {latestRun.id}</span>
              <span className="text-emerald-600 dark:text-emerald-400">Passed: {latestRun.totalPassed}</span>
              <span className="text-amber-600 dark:text-amber-400">Degraded: {latestRun.totalDegraded}</span>
              <span className="text-red-600 dark:text-red-400">Failed: {latestRun.totalFailed}</span>
              <span>{formatRelativeTime(latestRun.completedAt)}</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-lab text-lab-subtle">
                    <th className="py-2 pr-3 font-medium">Test</th>
                    <th className="py-2 pr-3 font-medium">Outcome</th>
                    <th className="py-2 pr-3 font-medium">Summary</th>
                    <th className="py-2 font-medium text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-lab">
                  {latestRun.results.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 pr-3 font-semibold text-lab whitespace-nowrap">
                        Test {r.code}: {r.name}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap font-mono uppercase">
                        <span className={
                          r.status === 'passed'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : r.status === 'degraded'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                        }>
                          {r.status}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 text-lab-muted">
                        <p>{r.summary}</p>
                        <p className="mt-0.5 text-[11px] text-lab-subtle">{r.evidence}</p>
                        {r.notes && <p className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">{r.notes}</p>}
                      </td>
                      <td className="py-2.5 font-mono tabular-nums text-right text-lab-subtle whitespace-nowrap">
                        {r.durationMs}ms
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Registered Specialist Agents Roster */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-lab flex items-center gap-2">
          <Cpu className="h-4 w-4 text-accent" />
          Specialist Multi-Agent Workforce ({agents.length} registered)
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {agents.map((ag) => (
            <div key={ag.id} className="rounded-xl border border-lab bg-lab-surface p-4 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-semibold text-lab">{ag.name}</p>
                <span className="font-mono text-[10px] uppercase text-accent">
                  {ag.department.replace('_', ' ')}
                </span>
              </div>
              <p className="text-xs font-medium text-lab-muted">{ag.role}</p>
              <p className="text-xs leading-relaxed text-lab-subtle">{ag.description}</p>
              <p className="pt-1 font-mono text-[10px] text-lab-subtle">
                Scope: {ag.writeScope} · {ag.isDynamic ? 'Dynamic Specialist' : 'Core Specialist'}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
