import { useEffect, useState, type FormEvent } from 'react';
import {
  BatteryCharging,
  Bell,
  Bluetooth,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  Flashlight,
  Home,
  MapPin,
  Nfc,
  Pause,
  Plane,
  Play,
  RotateCcw,
  RotateCw,
  Settings,
  Smartphone,
  Square,
  Trash2,
  Volume2,
  Wifi,
} from 'lucide-react';
import type {
  AgentDefinition,
  DeviceSandboxState,
  DurableTask,
  MemoryEntry,
  MissionRun,
  TestSuiteRun,
  UserProfile,
  WorkspaceId,
} from '../types.ts';
import { apiFetch, formatRelativeTime, statusLabel, statusTextClass } from '../lib/api.ts';
import {
  AgentsVerificationPanel,
  AutonomousMissionsPanel,
  SharedMemoryPanel,
} from './MissionWorkstation.tsx';

interface TasksWorkspaceProps {
  tasks: DurableTask[];
  selectedTaskId: string | null;
  onSelectTask: (id: string | null) => void;
  onTasksChange: (tasks: DurableTask[]) => void;
  missions: MissionRun[];
  selectedMissionId: string | null;
  onSelectMission: (id: string | null) => void;
  onMissionsChange: (missions: MissionRun[]) => void;
  memories: MemoryEntry[];
  onMemoriesChange: (memories: MemoryEntry[]) => void;
  agents: AgentDefinition[];
  testRuns: TestSuiteRun[];
  onTestRunsChange: (runs: TestSuiteRun[]) => void;
  onRefreshData: () => void;
  onOpenWorkspace: (ws: WorkspaceId) => void;
  deviceState: DeviceSandboxState;
  onDeviceStateChange: (state: DeviceSandboxState) => void;
  preferences: UserProfile['preferences'];
  onUpdatePreferences: (patch: Partial<UserProfile['preferences']>) => Promise<void>;
}

const WORKSPACE_TABS = [
  { id: 'missions', label: 'Autonomous Missions' },
  { id: 'queue', label: 'Task Queue & Device' },
  { id: 'memory', label: 'Shared Memory' },
  { id: 'verification', label: 'Agents & Verification' },
] as const;

const FILTER_TABS = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'paused', label: 'Paused' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
] as const;

export function TasksWorkspace({
  tasks,
  selectedTaskId,
  onSelectTask,
  onTasksChange,
  missions,
  selectedMissionId,
  onSelectMission,
  onMissionsChange,
  memories,
  onMemoriesChange,
  agents,
  testRuns,
  onTestRunsChange,
  onRefreshData,
  onOpenWorkspace,
  deviceState,
  onDeviceStateChange,
  preferences,
  onUpdatePreferences,
}: TasksWorkspaceProps) {
  const [viewTab, setViewTab] = useState<(typeof WORKSPACE_TABS)[number]['id']>('missions');
  const [objective, setObjective] = useState('');
  const [filter, setFilter] = useState<(typeof FILTER_TABS)[number]['id']>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copiedIntent, setCopiedIntent] = useState(false);
  const [companionOnline, setCompanionOnline] = useState(false);
  const [companionQueue, setCompanionQueue] = useState<Array<{ id: string; type: string; target: string; status: string; detail?: string }>>([]);
  const [companionTarget, setCompanionTarget] = useState('');

  useEffect(() => {
    if (viewTab !== 'queue') return;
    let active = true;
    const poll = () => {
      void apiFetch<{
        pairedOnline: boolean;
        queue: Array<{ id: string; type: string; target: string; status: string; detail?: string }>;
      }>('/api/companion/status')
        .then((res) => {
          if (!active) return;
          setCompanionOnline(Boolean(res.pairedOnline));
          setCompanionQueue(res.queue || []);
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 4000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [viewTab]);

  async function queueCompanionAction(type: string, target: string) {
    try {
      const res = await apiFetch<{ queue: Array<{ id: string; type: string; target: string; status: string; detail?: string }> }>(
        '/api/companion/queue',
        { method: 'POST', body: JSON.stringify({ type, target }) }
      );
      setCompanionQueue(res.queue || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not queue companion action.');
    }
  }

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) || tasks[0] || null;

  const filteredTasks = tasks.filter((task) => {
    if (filter === 'all') return true;
    if (filter === 'active') return ['queued', 'planning', 'running', 'recovering', 'waiting_for_user'].includes(task.status);
    if (filter === 'paused') return task.status === 'paused';
    if (filter === 'completed') return task.status === 'succeeded';
    return ['failed', 'partially_completed', 'cancelled'].includes(task.status);
  });

  function replaceTask(updated: DurableTask) {
    const exists = tasks.some((t) => t.id === updated.id);
    onTasksChange(
      exists ? tasks.map((t) => (t.id === updated.id ? updated : t)) : [updated, ...tasks]
    );
    onSelectTask(updated.id);
  }

  async function handleCreateTask(e: FormEvent) {
    e.preventDefault();
    if (!objective.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ task: DurableTask }>('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          objective: objective.trim(),
          workspace: 'tasks',
          useAiPlanner: true,
        }),
      });
      setObjective('');
      replaceTask(res.task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create task.');
    } finally {
      setBusy(false);
    }
  }

  async function runAction(taskId: string, action: 'step' | 'run-all' | 'pause' | 'resume' | 'cancel') {
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ task: DurableTask; deviceState?: DeviceSandboxState }>(
        `/api/tasks/${taskId}/${action}`,
        { method: 'POST' }
      );
      replaceTask(res.task);
      if (res.deviceState) onDeviceStateChange(res.deviceState);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Task action failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTask(taskId: string) {
    try {
      await apiFetch(`/api/tasks/${taskId}`, { method: 'DELETE' });
      const next = tasks.filter((t) => t.id !== taskId);
      onTasksChange(next);
      if (selectedTaskId === taskId) onSelectTask(next[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete task.');
    }
  }

  async function patchDevice(patch: Record<string, unknown>) {
    try {
      const res = await apiFetch<{ deviceState: DeviceSandboxState }>('/api/device/state', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      onDeviceStateChange(res.deviceState);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sandbox update failed.');
    }
  }

  const latestTap = selectedTask?.tapEvents[selectedTask.tapEvents.length - 1] ?? null;
  const markerPx = preferences.tapMarkerSize === 'sm' ? 28 : preferences.tapMarkerSize === 'lg' ? 52 : 40;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 pb-8 sm:px-8">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
              Autonomous Orchestrator &amp; Tasks
            </h1>
            <p className="mt-1 text-sm text-lab-subtle">
              Central multi-agent DAG coordinator, shared context memory, durable device steps, and live Tests A–L verification.
            </p>
          </div>
          {viewTab === 'queue' && (
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-lab-muted p-1 border border-lab">
              {FILTER_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`h-8 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap ${
 filter === tab.id
 ? 'bg-lab-surface text-lab shadow-xs border border-lab'
 : 'text-lab-muted hover:text-lab'
 }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-1 rounded-xl border border-lab bg-lab-muted p-1 w-fit">
          {WORKSPACE_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setViewTab(t.id)}
              className={`h-9 rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                viewTab === t.id
                  ? 'bg-lab-surface text-lab shadow-xs border border-lab'
                  : 'text-lab-muted hover:text-lab'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {viewTab === 'missions' && (
          <AutonomousMissionsPanel
            missions={missions}
            selectedMissionId={selectedMissionId}
            onSelectMission={onSelectMission}
            onMissionsChange={onMissionsChange}
            onRefreshData={onRefreshData}
            onOpenWorkspace={onOpenWorkspace}
          />
        )}

        {viewTab === 'memory' && (
          <SharedMemoryPanel memories={memories} onMemoriesChange={onMemoriesChange} />
        )}

        {viewTab === 'verification' && (
          <AgentsVerificationPanel
            agents={agents}
            testRuns={testRuns}
            onTestRunsChange={onTestRunsChange}
          />
        )}

        {viewTab === 'queue' && (
          <>
            {/* Create new task form */}
            <form onSubmit={handleCreateTask} className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                placeholder="Describe a task (e.g., Set an alarm for 07:15, Turn on Do Not Disturb, Save a note)"
                className="h-11 flex-1 rounded-xl border border-lab-strong bg-lab-surface px-4 text-sm text-neutral-900 outline-none focus-accent dark:text-neutral-100"
              />
              <button
                type="submit"
                disabled={busy || objective.trim().length < 3}
                className="bg-accent h-11 shrink-0 rounded-xl px-5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                Queue task
              </button>
            </form>

            {error && (
              <p className="text-sm text-red-700 dark:text-red-400" role="alert">
                {error}
              </p>
            )}

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {/* Left: Task List + Selected Task Detail */}
          <div className="space-y-4 lg:col-span-7">
            <div className="overflow-hidden rounded-xl border border-lab bg-lab-surface">
              <div className="flex items-center justify-between border-b border-lab px-4 py-3 text-xs font-medium text-lab-subtle">
                <span>Persisted queue</span>
                <span className="tabular-nums">{filteredTasks.length} task(s)</span>
              </div>
              {filteredTasks.length === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-sm font-medium text-lab">
                    No tasks match this filter.
                  </p>
                  <p className="mt-1 text-xs text-lab-subtle">
                    Queue an objective above to test durable closed-loop execution.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-lab">
                  {filteredTasks.map((task) => {
                    const doneCount = task.steps.filter((s) => s.status === 'succeeded').length;
                    const isSelected = selectedTask?.id === task.id;
                    return (
                      <li key={task.id}>
                        <button
                          type="button"
                          onClick={() => onSelectTask(task.id)}
                          className={`flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors ${
 isSelected
 ? 'bg-accent-soft'
 : 'hover-lab'
 }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-lab">
                              {task.objective}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-lab-subtle">
                              <span className={`font-medium ${statusTextClass(task.status)}`}>
                                {statusLabel(task.status)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {doneCount}/{task.steps.length} steps
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">{formatRelativeTime(task.updatedAt)}</span>
                              {task.scheduledFor && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="inline-flex items-center gap-1 text-accent font-medium">
                                    <Clock className="h-3 w-3" />
                                    {new Date(task.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                                    {task.scheduledRecipient ? ` → ${task.scheduledRecipient}` : ''}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <ChevronRight className="h-4 w-4 shrink-0 text-neutral-400" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {selectedTask && (
              <section className="rounded-xl border border-lab bg-lab-surface p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-lab">
                      {selectedTask.objective}
                    </h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-lab-subtle">
                      <span className={`font-medium ${statusTextClass(selectedTask.status)}`}>
                        {statusLabel(selectedTask.status)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{selectedTask.id}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{selectedTask.modelUsed}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteTask(selectedTask.id)}
                    aria-label="Delete task"
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-100 hover:text-red-600 dark:hover:bg-neutral-800"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                {/* Controls */}
                <div className="mt-4 flex flex-wrap items-center gap-2 border-b border-lab pb-4">
                  {!['succeeded', 'cancelled', 'paused'].includes(selectedTask.status) && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runAction(selectedTask.id, 'step')}
                        className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Next step</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runAction(selectedTask.id, 'run-all')}
                        className="flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-medium text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
                      >
                        <span>Run remaining</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runAction(selectedTask.id, 'pause')}
                        className="flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-medium text-lab hover-lab whitespace-nowrap"
                      >
                        <Pause className="h-3.5 w-3.5" />
                        <span>Pause</span>
                      </button>
                    </>
                  )}
                  {['paused', 'waiting_for_user', 'recovering'].includes(selectedTask.status) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runAction(selectedTask.id, 'resume')}
                      className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold whitespace-nowrap"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Resume checkpoint</span>
                    </button>
                  )}
                  {!['succeeded', 'cancelled'].includes(selectedTask.status) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runAction(selectedTask.id, 'cancel')}
                      className="flex h-9 items-center gap-1.5 rounded-lg border border-lab px-3 text-xs font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30 whitespace-nowrap"
                    >
                      <Square className="h-3.5 w-3.5" />
                      <span>Cancel</span>
                    </button>
                  )}
                </div>

                <p className="mt-3 text-xs text-lab-subtle">
                  Routing note: {selectedTask.routeReason}
                </p>

                {/* Steps */}
                <ol className="mt-4 divide-y divide-lab">
                  {selectedTask.steps.map((step) => (
                    <li key={step.id} className="py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-lab">
                            <span className="mr-2 font-mono text-xs text-neutral-400 tabular-nums">
                              0{step.index + 1}.
                            </span>
                            {step.title}
                          </p>
                          <p className="mt-0.5 text-xs text-lab-subtle">
                            {step.actionType.replace('_', ' ')} · Target: <span className="font-mono">{step.target}</span>
                            {step.nonIdempotent ? ' · Non-idempotent guard' : ''}
                          </p>
                          {step.result && (
                            <p className="mt-1.5 text-xs leading-relaxed text-lab-muted">
                              {step.result}
                            </p>
                          )}
                          {step.verification && (
                            <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
                              Verified: {step.verification}
                            </p>
                          )}
                          {step.error && (
                            <p className="mt-1 text-xs text-red-700 dark:text-red-400">
                              Error: {step.error}
                            </p>
                          )}
                        </div>
                        <span className={`shrink-0 text-xs font-medium ${statusTextClass(step.status)}`}>
                          {statusLabel(step.status)}
                        </span>
                      </div>
                    </li>
                  ))}
                </ol>

                {/* Closed-loop observations */}
                <div className="mt-5 border-t border-lab pt-4">
                  <h3 className="text-xs font-semibold text-lab-muted">
                    Closed-loop observation log
                  </h3>
                  <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto pr-1 text-xs">
                    {selectedTask.observations.slice().reverse().map((obs) => (
                      <li
                        key={obs.id}
                        className="flex items-start gap-2 text-lab-muted"
                      >
                        <span className="w-16 shrink-0 font-mono text-[11px] uppercase text-neutral-400">
                          {obs.phase}
                        </span>
                        <span className="flex-1">{obs.summary}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            )}
          </div>

          {/* Right: Interactive Web Sandbox Device Simulator + Visible Tap Feedback */}
          <aside className="space-y-4 lg:sticky lg:top-6 lg:col-span-5">
            <div className="rounded-xl border border-lab bg-lab-surface p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-lab">
                    Device Controls
                  </h2>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-lab-muted">
                  <input
                    type="checkbox"
                    checked={preferences.tapFeedbackEnabled}
                    onChange={(e) => void onUpdatePreferences({ tapFeedbackEnabled: e.target.checked })}
                    className="h-4 w-4 rounded border-lab accent-control"
                  />
                  <span>Tap marker</span>
                </label>
              </div>

              {/* Phone Viewport Frame */}
              <div className="relative mx-auto mt-4 aspect-[9/15] w-full max-w-[290px] overflow-hidden rounded-[2rem] border border-neutral-300 bg-neutral-950 p-2.5 shadow-sm dark:border-neutral-700">
                <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[1.45rem] bg-lab-canvas text-lab">
                  {/* Simulated status strip */}
                  <div className="flex items-center justify-between px-4 py-2 text-[11px] font-mono tabular-nums text-lab-muted">
                    <span>09:41</span>
                    <span>
                      {deviceState.wifiEnabled ? 'Wi-Fi' : 'Offline'} · {deviceState.brightness}%
                    </span>
                  </div>

                  {/* Screen Content */}
                  <div
                    className="flex-1 overflow-y-auto px-4 py-3"
                    style={{ opacity: Math.max(0.45, deviceState.brightness / 100) }}
                  >
                    {deviceState.activeScreen === 'home' && (
                      <div className="space-y-4">
                        <div className="relative overflow-hidden rounded-xl border border-lab dark:border-neutral-700">
                          <img
                            src="/src/assets/images/rare_device_canvas_bg_1797912021116.jpg"
                            alt="Minimal concrete wallpaper"
                            referrerPolicy="no-referrer"
                            className="h-24 w-full object-cover"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
                          <p className="absolute bottom-2 left-3 text-xs font-semibold text-white">
                            Sandbox Home
                          </p>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() => void patchDevice({ activeScreen: 'clock' })}
                            className="flex flex-col items-center gap-1.5 rounded-xl border border-lab bg-lab-surface py-3 text-[11px] font-medium text-lab hover-lab"
                          >
                            <Bell className="h-4 w-4 text-accent" />
                            <span>Clock</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void patchDevice({ activeScreen: 'settings' })}
                            className="flex flex-col items-center gap-1.5 rounded-xl border border-lab bg-lab-surface py-3 text-[11px] font-medium text-lab hover-lab"
                          >
                            <Settings className="h-4 w-4 text-accent" />
                            <span>Settings</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void patchDevice({ activeScreen: 'notes' })}
                            className="flex flex-col items-center gap-1.5 rounded-xl border border-lab bg-lab-surface py-3 text-[11px] font-medium text-lab hover-lab"
                          >
                            <FileText className="h-4 w-4 text-accent" />
                            <span>Notes</span>
                          </button>
                        </div>
                        <p className="text-[11px] text-lab-subtle">
                          {deviceState.alarms.filter((a) => a.enabled).length} active alarm(s) · DND {deviceState.doNotDisturb ? 'On' : 'Off'}
                        </p>
                      </div>
                    )}

                    {deviceState.activeScreen === 'clock' && (
                      <div className="space-y-3">
                        <p className="text-sm font-semibold">Alarms</p>
                        {deviceState.alarms.map((alarm) => (
                          <div
                            key={alarm.id}
                            className="flex items-center justify-between rounded-xl border border-lab bg-lab-surface px-3 py-2.5"
                          >
                            <div>
                              <p className="font-mono text-base font-semibold tabular-nums">{alarm.time}</p>
                              <p className="text-[11px] text-neutral-500 truncate max-w-[125px]">{alarm.label}</p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void patchDevice({ toggleAlarmId: alarm.id })}
                              className={`h-7 rounded-md px-2.5 text-[11px] font-medium ${
 alarm.enabled
 ? 'bg-accent'
 : 'bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300'
 }`}
                            >
                              {alarm.enabled ? 'On' : 'Off'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {deviceState.activeScreen === 'settings' && (
                      <div className="space-y-2">
                        <p className="text-sm font-semibold">Quick Settings</p>
                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          {(
                            [
                              { key: 'wifiEnabled', label: 'Wi-Fi', val: deviceState.wifiEnabled, icon: Wifi },
                              { key: 'bluetoothEnabled', label: 'Bluetooth', val: Boolean(deviceState.bluetoothEnabled), icon: Bluetooth },
                              { key: 'mobileDataEnabled', label: 'Data', val: deviceState.mobileDataEnabled !== false, icon: Smartphone },
                              { key: 'airplaneMode', label: 'Airplane', val: Boolean(deviceState.airplaneMode), icon: Plane },
                              { key: 'locationEnabled', label: 'Location', val: deviceState.locationEnabled !== false, icon: MapPin },
                              { key: 'hotspotEnabled', label: 'Hotspot', val: Boolean(deviceState.hotspotEnabled), icon: Wifi },
                              { key: 'flashlightEnabled', label: 'Torch', val: Boolean(deviceState.flashlightEnabled), icon: Flashlight },
                              { key: 'batterySaver', label: 'Battery', val: Boolean(deviceState.batterySaver), icon: BatteryCharging },
                              { key: 'autoRotate', label: 'Rotate', val: deviceState.autoRotate !== false, icon: RotateCw },
                              { key: 'nfcEnabled', label: 'NFC', val: Boolean(deviceState.nfcEnabled), icon: Nfc },
                            ] as const
                          ).map((item) => {
                            const Icon = item.icon;
                            return (
                              <button
                                key={item.key}
                                type="button"
                                onClick={() => void patchDevice({ [item.key]: !item.val })}
                                className={`flex items-center justify-between rounded-lg border px-2 py-2 font-medium transition-colors ${
                                  item.val ? 'border-accent bg-accent-soft text-accent' : 'border-lab bg-lab-surface text-lab-muted'
                                }`}
                              >
                                <span className="flex items-center gap-1.5 truncate">
                                  <Icon className="h-3.5 w-3.5 shrink-0" />
                                  <span className="truncate">{item.label}</span>
                                </span>
                                <span className="text-[10px]">{item.val ? 'On' : 'Off'}</span>
                              </button>
                            );
                          })}
                        </div>

                        <button
                          type="button"
                          onClick={() => void patchDevice({ doNotDisturb: !deviceState.doNotDisturb })}
                          className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-[11px] font-medium ${
                            deviceState.doNotDisturb ? 'border-accent bg-accent-soft text-accent' : 'border-lab bg-lab-surface text-lab'
                          }`}
                        >
                          <span>Do Not Disturb</span>
                          <span>{deviceState.doNotDisturb ? 'On' : 'Off'}</span>
                        </button>

                        <div className="grid grid-cols-3 gap-1 rounded-lg border border-lab bg-lab-surface p-1 text-[10px]">
                          {(['ring', 'vibrate', 'silent'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => void patchDevice({ ringerMode: m })}
                              className={`h-6 rounded capitalize font-medium ${
                                (deviceState.ringerMode || 'ring') === m ? 'bg-accent' : 'text-lab-muted'
                              }`}
                            >
                              {m}
                            </button>
                          ))}
                        </div>

                        <div className="rounded-lg border border-lab bg-lab-surface px-2.5 py-2 text-[11px]">
                          <div className="flex justify-between">
                            <span className="flex items-center gap-1 font-medium"><Volume2 className="h-3 w-3 text-accent" /> Volume</span>
                            <span className="font-mono tabular-nums">{deviceState.volume ?? 70}%</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={deviceState.volume ?? 70}
                            onChange={(e) => void patchDevice({ volume: Number(e.target.value) })}
                            className="mt-1.5 w-full accent-control"
                          />
                        </div>

                        <div className="rounded-lg border border-lab bg-lab-surface px-2.5 py-2 text-[11px]">
                          <div className="flex justify-between">
                            <span className="font-medium">Brightness</span>
                            <span className="font-mono tabular-nums">{deviceState.brightness}%</span>
                          </div>
                          <input
                            type="range"
                            min={10}
                            max={100}
                            value={deviceState.brightness}
                            onChange={(e) => void patchDevice({ brightness: Number(e.target.value) })}
                            className="mt-1.5 w-full accent-control"
                          />
                        </div>
                      </div>
                    )}

                    {deviceState.activeScreen === 'notes' && (
                      <div className="space-y-2.5">
                        <p className="text-sm font-semibold">Saved Notes</p>
                        {deviceState.notes.map((note) => (
                          <div
                            key={note.id}
                            className="rounded-xl border border-lab bg-lab-surface px-3 py-2.5"
                          >
                            <p className="text-xs font-semibold">{note.title}</p>
                            <p className="mt-0.5 text-[11px] text-lab-muted">
                              {note.body}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Tap Marker Ripple Overlay */}
                  {preferences.tapFeedbackEnabled && latestTap && (
                    <div
                      key={latestTap.id}
                      className="pointer-events-none absolute inset-0"
                      aria-hidden="true"
                    >
                      <div
                        className="animate-tap-ripple absolute rounded-full border-2"
                        style={{
                          left: `${latestTap.x}%`,
                          top: `${latestTap.y}%`,
                          width: markerPx,
                          height: markerPx,
                          borderColor: preferences.tapMarkerColor,
                          backgroundColor: `${preferences.tapMarkerColor}22`,
                        }}
                      />
                      <div
                        className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                        style={{
                          left: `${latestTap.x}%`,
                          top: `${latestTap.y}%`,
                          backgroundColor: preferences.tapMarkerColor,
                        }}
                      />
                    </div>
                  )}

                  {/* Phone bottom nav bar */}
                  <div className="flex items-center justify-around border-t border-lab bg-lab-shell py-2">
                    <button
                      type="button"
                      onClick={() => void patchDevice({ activeScreen: 'home' })}
                      className="flex h-8 w-10 items-center justify-center rounded-md text-lab-muted hover-lab hover:text-lab"
                      aria-label="Sandbox home"
                    >
                      <Home className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void patchDevice({ activeScreen: 'clock' })}
                      className="flex h-8 w-10 items-center justify-center rounded-md text-lab-muted hover-lab hover:text-lab"
                      aria-label="Sandbox clock"
                    >
                      <Bell className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void patchDevice({ activeScreen: 'notes' })}
                      className="flex h-8 w-10 items-center justify-center rounded-md text-lab-muted hover-lab hover:text-lab"
                      aria-label="Sandbox notes"
                    >
                      <FileText className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void patchDevice({ activeScreen: 'settings' })}
                      className="flex h-8 w-10 items-center justify-center rounded-md text-lab-muted hover-lab hover:text-lab"
                      aria-label="Sandbox settings"
                    >
                      <Settings className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Accessible Tap Marker Settings */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-lab pt-3 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-lab-subtle">Color</span>
                  {(['#1D4ED8', '#0F766E', '#B45309', '#DC2626'] as const).map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => void onUpdatePreferences({ tapMarkerColor: color })}
                      aria-label={`Set tap marker color ${color}`}
                      className={`h-5 w-5 rounded-full border-2 ${
 preferences.tapMarkerColor === color
 ? 'border-neutral-900 dark:border-white'
 : 'border-transparent'
 }`}
                      style={{ backgroundColor: color }}
                    />
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  {(['sm', 'md', 'lg'] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => void onUpdatePreferences({ tapMarkerSize: size })}
                      className={`h-7 rounded px-2 font-mono uppercase ${
 preferences.tapMarkerSize === size
 ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
 : 'text-neutral-500 hover-lab'
 }`}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>

              {/* Generated Android Intent deep link */}
              {deviceState.lastIntentUrl && (
                <div className="mt-3 rounded-lg border border-lab bg-lab-muted p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-lab-muted">
                      Generated Android intent URI
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(deviceState.lastIntentUrl || '');
                        setCopiedIntent(true);
                        setTimeout(() => setCopiedIntent(false), 1800);
                      }}
                      className="flex items-center gap-1 text-[11px] font-medium text-accent"
                    >
                      {copiedIntent ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      <span>{copiedIntent ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <p className="mt-1 break-all font-mono text-[10px] text-lab-subtle">
                    {deviceState.lastIntentUrl}
                  </p>
                </div>
              )}

              {/* Tap coordinate log */}
              {selectedTask && selectedTask.tapEvents.length > 0 && (
                <div className="mt-3 border-t border-lab pt-3">
                  <p className="text-xs font-semibold text-lab-muted">
                    Action coordinate log
                  </p>
                  <ul className="mt-1.5 space-y-1 font-mono text-[11px] text-lab-subtle">
                    {selectedTask.tapEvents.slice(-5).reverse().map((ev) => (
                      <li key={ev.id} className="flex justify-between gap-2">
                        <span className="truncate">{ev.label}</span>
                        <span className="shrink-0 tabular-nums">
                          ({ev.x}%, {ev.y}%)
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {/* Native Android Companion (ZeroTap-style Accessibility Pairing) */}
              <div className="mt-4 border-t border-lab pt-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-lab">Android Companion</p>
                  <span className={`font-mono text-[10px] uppercase ${companionOnline ? 'text-emerald-600 dark:text-emerald-400' : 'text-lab-subtle'}`}>
                    {companionOnline ? 'Paired online' : 'Awaiting APK'}
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-lab-subtle">
                  Web browsers cannot tap outside apps. Install the native APK and enable Accessibility to let Rare operate your phone.
                </p>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={companionTarget}
                    onChange={(e) => setCompanionTarget(e.target.value)}
                    placeholder="App or button label (e.g. WhatsApp)"
                    className="h-8 min-w-0 flex-1 rounded-md border border-lab-strong bg-lab-surface px-2.5 text-[11px] text-lab outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void queueCompanionAction('open_app', companionTarget || 'Settings')}
                    className="bg-accent h-8 shrink-0 rounded-md px-2.5 text-[11px] font-semibold"
                  >
                    Open
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => void queueCompanionAction('inspect_screen', '')} className="h-7 rounded border border-lab bg-lab-muted px-2 text-[10px] font-medium text-lab hover-lab">Inspect</button>
                  <button type="button" onClick={() => void queueCompanionAction('global_action', 'home')} className="h-7 rounded border border-lab bg-lab-muted px-2 text-[10px] font-medium text-lab hover-lab">Home</button>
                  <button type="button" onClick={() => void queueCompanionAction('global_action', 'back')} className="h-7 rounded border border-lab bg-lab-muted px-2 text-[10px] font-medium text-lab hover-lab">Back</button>
                  <button type="button" onClick={() => void queueCompanionAction('global_action', 'recents')} className="h-7 rounded border border-lab bg-lab-muted px-2 text-[10px] font-medium text-lab hover-lab">Recents</button>
                </div>
                {companionQueue.length > 0 && (
                  <ul className="space-y-1 font-mono text-[10px] text-lab-subtle">
                    {companionQueue.slice(0, 4).map((q) => (
                      <li key={q.id} className="flex items-center justify-between gap-2">
                        <span className="truncate">{q.type}{q.target ? `: ${q.target}` : ''}</span>
                        <span className="shrink-0 uppercase">{q.status}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <a
                  href="/api/android-companion/download"
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3 text-[11px] font-semibold text-lab hover-lab"
                >
                  <Download className="h-3.5 w-3.5 text-accent" />
                  <span>Download RareAndroid.zip (APK project)</span>
                </a>
              </div>
            </div>
          </aside>
        </div>
          </>
        )}
      </div>
    </div>
  );
}
