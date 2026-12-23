import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Home, MessageSquare, PanelLeft, WifiOff } from 'lucide-react';
import type {
  AgentDefinition,
  AuditEntry,
  ChatThread,
  DeviceSandboxState,
  DocumentItem,
  DurableTask,
  GapMatrixRow,
  IntegrationEntry,
  MemoryEntry,
  MissionRun,
  ModelCapabilityEntry,
  PluginCatalogItem,
  ResearchReport,
  SelfBuildProposal,
  SoftwareProject,
  StudioArtifact,
  TaskRoutingEntry,
  TestSuiteRun,
  UpdateStatusInfo,
  UserProfile,
  WorkspaceId,
} from './types.ts';
import { apiFetch, setInMemoryToken } from './lib/api.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { AssistantOverlay } from './components/AssistantOverlay.tsx';
import { ChatWorkspace } from './components/ChatWorkspace.tsx';
import { DocumentsWorkspace } from './components/DocumentsWorkspace.tsx';
import { PluginsWorkspace } from './components/PluginsWorkspace.tsx';
import { ProjectsWorkspace } from './components/ProjectsWorkspace.tsx';
import { RegistryWorkspace } from './components/RegistryWorkspace.tsx';
import { ResearchWorkspace } from './components/ResearchWorkspace.tsx';
import { SelfBuildWorkspace } from './components/SelfBuildWorkspace.tsx';
import { SettingsWorkspace } from './components/SettingsWorkspace.tsx';
import { Sidebar, WORKSPACE_NAV } from './components/Sidebar.tsx';
import { StudioWorkspace } from './components/StudioWorkspace.tsx';
import { TasksWorkspace } from './components/TasksWorkspace.tsx';
import { VoiceCallModal } from './components/VoiceCallModal.tsx';

interface ToolchainEntry {
  name: string;
  status: 'available' | 'unavailable';
  note: string;
}

const DEFAULT_DEVICE: DeviceSandboxState = {
  activeScreen: 'home',
  wifiEnabled: true,
  bluetoothEnabled: false,
  mobileDataEnabled: true,
  doNotDisturb: false,
  airplaneMode: false,
  locationEnabled: true,
  hotspotEnabled: false,
  flashlightEnabled: false,
  batterySaver: false,
  autoRotate: true,
  nfcEnabled: false,
  ringerMode: 'ring',
  volume: 70,
  brightness: 72,
  alarms: [],
  notes: [],
  lastUpdated: new Date().toISOString(),
};

const OFFLINE_DOCS_KEY = 'rare_offline_docs_cache';

function applyThemeAndAccent(theme: 'light' | 'dark', accentColor: string | undefined) {
  if (theme === 'dark') {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
  document.documentElement.setAttribute('data-accent', accentColor || 'blue');
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState('');
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>('chat');
  const [navStack, setNavStack] = useState<WorkspaceId[]>([]);
  const [offline, setOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(() => {
    try {
      const saved = localStorage.getItem('rare_desktop_sidebar');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<DurableTask[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [missions, setMissions] = useState<MissionRun[]>([]);
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [testRuns, setTestRuns] = useState<TestSuiteRun[]>([]);
  const [deviceState, setDeviceState] = useState<DeviceSandboxState>(DEFAULT_DEVICE);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [studioArtifacts, setStudioArtifacts] = useState<StudioArtifact[]>([]);
  const [reports, setReports] = useState<ResearchReport[]>([]);
  const [projects, setProjects] = useState<SoftwareProject[]>([]);
  const [toolchains, setToolchains] = useState<ToolchainEntry[]>([]);
  const [proposals, setProposals] = useState<SelfBuildProposal[]>([]);
  const [models, setModels] = useState<ModelCapabilityEntry[]>([]);
  const [routing, setRouting] = useState<TaskRoutingEntry[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationEntry[]>([]);
  const [plugins, setPlugins] = useState<PluginCatalogItem[]>([]);
  const [persistentPluginEncryption, setPersistentPluginEncryption] = useState(false);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [gapMatrix, setGapMatrix] = useState<GapMatrixRow[]>([]);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusInfo | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [voiceCallOpen, setVoiceCallOpen] = useState(false);
  const [queuedPrompt, setQueuedPrompt] = useState<string | null>(null);
  const [wakeEnabled, setWakeEnabled] = useState(false);
  const wakeRecRef = useRef<{ stop: () => void } | null>(null);

  const assistantName = user?.preferences.assistantName?.trim() || 'Rare';
  const preferredUserName = user?.preferences.preferredUserName?.trim() || '';

  const wakeSupported =
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

  const hydrateAll = useCallback(async () => {
    setBootError('');
    try {
      const [
        authRes,
        threadsRes,
        tasksRes,
        deviceRes,
        docsRes,
        studioRes,
        researchRes,
        projectsRes,
        selfBuildRes,
        modelsRes,
        intRes,
        pluginsRes,
        auditRes,
        gapRes,
        updatesRes,
        missionsRes,
        memoryRes,
        agentsRes,
        testsRes,
      ] = await Promise.all([
        apiFetch<{ user: UserProfile }>('/api/auth/me'),
        apiFetch<{ threads: ChatThread[] }>('/api/chat/threads'),
        apiFetch<{ tasks: DurableTask[] }>('/api/tasks'),
        apiFetch<{ deviceState: DeviceSandboxState }>('/api/device/state'),
        apiFetch<{ documents: DocumentItem[] }>('/api/documents'),
        apiFetch<{ artifacts: StudioArtifact[] }>('/api/studio'),
        apiFetch<{ reports: ResearchReport[] }>('/api/research'),
        apiFetch<{ projects: SoftwareProject[]; toolchains: ToolchainEntry[] }>('/api/projects'),
        apiFetch<{ proposals: SelfBuildProposal[] }>('/api/self-build'),
        apiFetch<{ models: ModelCapabilityEntry[]; routing?: TaskRoutingEntry[] }>('/api/models'),
        apiFetch<{ integrations: IntegrationEntry[] }>('/api/integrations'),
        apiFetch<{ plugins: PluginCatalogItem[]; persistentEncryptionConfigured: boolean }>('/api/plugins'),
        apiFetch<{ entries: AuditEntry[] }>('/api/audit'),
        apiFetch<{ rows: GapMatrixRow[] }>('/api/gap-matrix'),
        apiFetch<{ status: UpdateStatusInfo }>('/api/updates/status'),
        apiFetch<{ missions: MissionRun[] }>('/api/missions'),
        apiFetch<{ memories: MemoryEntry[] }>('/api/memory'),
        apiFetch<{ agents: AgentDefinition[] }>('/api/agents'),
        apiFetch<{ runs: TestSuiteRun[] }>('/api/tests/runs'),
      ]);

      setUser(authRes.user);
      setThreads(threadsRes.threads);
      setActiveThreadId((prev) =>
        prev && threadsRes.threads.some((t) => t.id === prev) ? prev : threadsRes.threads[0]?.id ?? null
      );
      setTasks(tasksRes.tasks);
      setSelectedTaskId((prev) =>
        prev && tasksRes.tasks.some((t) => t.id === prev) ? prev : tasksRes.tasks[0]?.id ?? null
      );
      setMissions(missionsRes.missions || []);
      setSelectedMissionId((prev) =>
        prev && (missionsRes.missions || []).some((m) => m.id === prev)
          ? prev
          : missionsRes.missions?.[0]?.id ?? null
      );
      setMemories(memoryRes.memories || []);
      setAgents(agentsRes.agents || []);
      setTestRuns(testsRes.runs || []);
      setDeviceState(deviceRes.deviceState);
      setDocuments(docsRes.documents);
      try {
        localStorage.setItem(OFFLINE_DOCS_KEY, JSON.stringify(docsRes.documents.slice(0, 60)));
      } catch {
        // ignore quota errors
      }
      setStudioArtifacts(studioRes.artifacts || []);
      setReports(researchRes.reports);
      setProjects(projectsRes.projects);
      setToolchains(projectsRes.toolchains);
      setProposals(selfBuildRes.proposals);
      setModels(modelsRes.models);
      if (modelsRes.routing) setRouting(modelsRes.routing);
      setIntegrations(intRes.integrations);
      setPlugins(pluginsRes.plugins);
      setPersistentPluginEncryption(Boolean(pluginsRes.persistentEncryptionConfigured));
      setAuditLog(auditRes.entries);
      setGapMatrix(gapRes.rows);
      setUpdateStatus(updatesRes.status);

      applyThemeAndAccent(authRes.user.preferences.theme, authRes.user.preferences.accentColor);
    } catch (err) {
      try {
        const cachedDocs = localStorage.getItem(OFFLINE_DOCS_KEY);
        if (cachedDocs) setDocuments(JSON.parse(cachedDocs) as DocumentItem[]);
      } catch {
        // ignore parse errors
      }
      setBootError(err instanceof Error ? err.message : 'Unable to reach Rare server.');
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void hydrateAll();
  }, [hydrateAll]);

  // Track online/offline state for PWA offline mode
  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Global live polling when any autonomous mission is active so Chat, Projects, Self-Build, and Tasks stay in sync
  const hasActiveMission = missions.some((m) => ['queued', 'planning', 'running'].includes(m.status));
  useEffect(() => {
    if (!hasActiveMission || offline) return;
    const timer = window.setInterval(() => {
      void apiFetch<{ missions: MissionRun[] }>('/api/missions')
        .then((res) => {
          if (Array.isArray(res.missions)) setMissions(res.missions);
        })
        .catch(() => {});
    }, 2200);
    return () => window.clearInterval(timer);
  }, [hasActiveMission, offline]);

  // Browser Back navigation closes drawers/overlays first, then steps through in-app history
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (overlayOpen) {
        setOverlayOpen(false);
        return;
      }
      if (mobileSidebarOpen) {
        setMobileSidebarOpen(false);
        return;
      }
      const next = (event.state as { workspace?: WorkspaceId } | null)?.workspace;
      if (next) {
        setActiveWorkspace(next);
        setNavStack((prev) => prev.slice(0, -1));
      } else if (navStack.length > 0) {
        const previous = navStack[navStack.length - 1];
        setNavStack((prev) => prev.slice(0, -1));
        setActiveWorkspace(previous);
      } else if (activeWorkspace !== 'chat') {
        setActiveWorkspace('chat');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [overlayOpen, mobileSidebarOpen, activeWorkspace, navStack]);

  // Keyboard shortcuts: Alt+R / Ctrl+K toggles overlay, Escape closes active modal/drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.altKey && e.key.toLowerCase() === 'r') || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        setOverlayOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        if (authOpen) setAuthOpen(false);
        else if (voiceCallOpen) setVoiceCallOpen(false);
        else if (overlayOpen) setOverlayOpen(false);
        else if (mobileSidebarOpen) setMobileSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authOpen, voiceCallOpen, overlayOpen, mobileSidebarOpen]);

  useEffect(() => {
    try {
      localStorage.setItem('rare_desktop_sidebar', String(desktopSidebarOpen));
    } catch {
      // ignore storage errors
    }
  }, [desktopSidebarOpen]);

  // Optional active-tab "Hey Rare" wake-phrase listener
  useEffect(() => {
    if (!wakeEnabled || !wakeSupported) {
      wakeRecRef.current?.stop();
      wakeRecRef.current = null;
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) return;

    let cancelled = false;
    const rec = new SpeechRec() as {
      continuous: boolean;
      interimResults: boolean;
      lang: string;
      onresult: (e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
      stop: () => void;
    };
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.onresult = (event) => {
      const results = event.results;
      const last = results[results.length - 1]?.[0]?.transcript?.toLowerCase() || '';
      if (last.includes(`hey ${assistantName.toLowerCase()}`) || last.includes('hey rare')) {
        setOverlayOpen(true);
      }
    };
    rec.onerror = () => {
      if (!cancelled) setWakeEnabled(false);
    };
    rec.onend = () => {
      if (!cancelled && wakeEnabled) {
        try {
          rec.start();
        } catch {
          setWakeEnabled(false);
        }
      }
    };
    try {
      rec.start();
      wakeRecRef.current = rec;
    } catch {
      setWakeEnabled(false);
    }

    return () => {
      cancelled = true;
      try {
        rec.stop();
      } catch {
        // ignore stop errors
      }
    };
  }, [wakeEnabled, wakeSupported, assistantName]);

  useEffect(() => {
    document.title = assistantName;
  }, [assistantName]);

  function navigateWorkspace(next: WorkspaceId) {
    if (next === activeWorkspace) return;
    setNavStack((prev) => [...prev.slice(-15), activeWorkspace]);
    window.history.pushState({ workspace: next }, '', `#${next}`);
    setActiveWorkspace(next);
  }

  function handleNavigateBack() {
    if (overlayOpen) {
      setOverlayOpen(false);
      return;
    }
    if (voiceCallOpen) {
      setVoiceCallOpen(false);
      return;
    }
    if (mobileSidebarOpen) {
      setMobileSidebarOpen(false);
      return;
    }
    if (navStack.length > 0) {
      const previous = navStack[navStack.length - 1];
      setNavStack((prev) => prev.slice(0, -1));
      setActiveWorkspace(previous);
    } else if (activeWorkspace !== 'chat') {
      setActiveWorkspace('chat');
    }
  }

  function handleNavigateHome() {
    if (activeWorkspace !== 'chat') {
      setNavStack((prev) => [...prev.slice(-15), activeWorkspace]);
      window.history.pushState({ workspace: 'chat' }, '', '#chat');
      setActiveWorkspace('chat');
    }
  }

  async function updatePreferences(patch: Partial<UserProfile['preferences']>) {
    if (!user) return;
    const nextTheme = patch.theme ?? user.preferences.theme;
    const nextAccent = patch.accentColor ?? user.preferences.accentColor ?? 'blue';
    applyThemeAndAccent(nextTheme, nextAccent);

    const res = await apiFetch<{ user: UserProfile }>('/api/profile/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    setUser(res.user);
    applyThemeAndAccent(res.user.preferences.theme, res.user.preferences.accentColor);
  }

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setInMemoryToken(null);
    await hydrateAll();
  }

  async function handleQuickTaskAction(taskId: string, action: 'pause' | 'resume') {
    const res = await apiFetch<{ task: DurableTask }>(`/api/tasks/${taskId}/${action}`, { method: 'POST' });
    setTasks((prev) => prev.map((t) => (t.id === taskId ? res.task : t)));
  }

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-lab-canvas">
        <div className="text-center">
          <p className="font-display text-lg font-bold text-lab">
            Rare
          </p>
          <p className="mt-1 text-xs text-lab-subtle">
            Restoring workspace state...
          </p>
        </div>
      </div>
    );
  }

  if (bootError || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-lab-canvas p-6">
        <div className="max-w-md rounded-2xl border border-lab bg-lab-surface p-6 text-center">
          <h1 className="font-display text-lg font-bold text-lab">
            Unable to load Rare
          </h1>
          <p className="mt-2 text-sm text-lab-muted">{bootError}</p>
          <button
            type="button"
            onClick={() => {
              setBooting(true);
              void hydrateAll();
            }}
            className="bg-accent mt-4 h-10 rounded-lg px-4 text-sm font-semibold"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const activeNav = WORKSPACE_NAV.find((w) => w.id === activeWorkspace);
  const activeTask =
    tasks.find((t) =>
      ['running', 'queued', 'planning', 'paused', 'recovering', 'waiting_for_user'].includes(t.status)
    ) || null;
  const activeTaskCount =
    tasks.filter((t) =>
      ['running', 'queued', 'planning', 'recovering', 'waiting_for_user'].includes(t.status)
    ).length +
    missions.filter((m) =>
      ['running', 'queued', 'planning', 'waiting_for_approval'].includes(m.status)
    ).length;

  return (
    <div className="flex h-dvh min-h-0 w-full overflow-hidden bg-lab-canvas text-lab">
      <Sidebar
        active={activeWorkspace}
        onSelect={navigateWorkspace}
        user={user}
        assistantName={assistantName}
        activeTaskCount={activeTaskCount}
        desktopOpen={desktopSidebarOpen}
        onToggleDesktop={() => setDesktopSidebarOpen((v) => !v)}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={() => void handleLogout()}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 sm:gap-3 border-b border-lab bg-lab-shell px-2.5 sm:px-6">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open sidebar navigation"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-lab-muted transition-colors hover-lab hover:text-lab lg:hidden"
            >
              <PanelLeft className="h-5 w-5" />
            </button>

            {!desktopSidebarOpen && (
              <button
                type="button"
                onClick={() => setDesktopSidebarOpen(true)}
                aria-label="Expand sidebar"
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg text-lab-muted transition-colors hover-lab hover:text-lab lg:flex"
              >
                <PanelLeft className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleNavigateBack}
              disabled={navStack.length === 0 && activeWorkspace === 'chat' && !overlayOpen && !voiceCallOpen}
              aria-label="Go back to previous view"
              title="Back"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-lab-muted transition-colors hover-lab hover:text-lab disabled:opacity-35 disabled:pointer-events-none"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={handleNavigateHome}
              aria-label="Go to home assistant"
              title="Home"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-lab-muted transition-colors hover-lab hover:text-lab"
            >
              <Home className="h-4 w-4" />
            </button>

            <span className="text-lab-subtle opacity-50" aria-hidden="true">
              /
            </span>
            <span className="truncate text-sm font-semibold text-lab">
              {activeNav?.label ?? 'Workspace'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {offline && (
              <span className="inline-flex h-8 items-center gap-1 text-xs font-medium text-amber-500">
                <WifiOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Offline</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => setOverlayOpen(true)}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-medium text-lab transition-colors hover-lab whitespace-nowrap shrink-0"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Overlay</span>
            </button>

            {user.isGuest ? (
              <button
                type="button"
                onClick={() => setAuthOpen(true)}
                className="bg-accent h-9 rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                Sign in
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigateWorkspace('settings')}
                title={`${user.displayName} (${user.email})`}
                className="flex h-9 items-center gap-2 rounded-lg border border-lab px-2.5 text-xs font-medium text-lab hover-lab whitespace-nowrap shrink-0"
              >
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-[10px] font-semibold">
                  {user.initials}
                </span>
                <span className="hidden sm:inline max-w-[120px] truncate">{user.displayName}</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {activeWorkspace === 'chat' && (
            <ChatWorkspace
              threads={threads}
              activeThreadId={activeThreadId}
              onSelectThread={setActiveThreadId}
              onThreadsChanged={setThreads}
              onTaskCreated={(task) => {
                setTasks((prev) => [task, ...prev.filter((t) => t.id !== task.id)]);
                setSelectedTaskId(task.id);
              }}
              missions={missions}
              onMissionCreated={(mission) => {
                setMissions((prev) => [mission, ...prev.filter((m) => m.id !== mission.id)]);
                setSelectedMissionId(mission.id);
              }}
              onMissionUpdated={(mission) => {
                setMissions((prev) => {
                  const exists = prev.some((m) => m.id === mission.id);
                  return exists ? prev.map((m) => (m.id === mission.id ? mission : m)) : [mission, ...prev];
                });
              }}
              onOpenTask={(taskId) => {
                setSelectedTaskId(taskId);
                navigateWorkspace('tasks');
              }}
              onOpenMission={(missionId) => {
                setSelectedMissionId(missionId);
                navigateWorkspace('tasks');
              }}
              onOpenWorkspace={navigateWorkspace}
              onRefreshData={() => void hydrateAll()}
              models={models}
              selectedModelId={user.preferences.defaultModelId}
              onSelectModel={(defaultModelId) => void updatePreferences({ defaultModelId })}
              assistantName={assistantName}
              preferredUserName={preferredUserName}
              onUserUpdated={setUser}
              onOpenVoiceCall={() => setVoiceCallOpen(true)}
              executionMode={user.preferences.executionMode || 'work'}
              permissionMode={user.preferences.permissionMode || 'auto'}
              speedMode={user.preferences.speedMode || 'fast'}
              onChangeExecutionMode={(executionMode) => void updatePreferences({ executionMode })}
              onChangePermissionMode={(permissionMode) => void updatePreferences({ permissionMode })}
              onChangeSpeedMode={(speedMode) => void updatePreferences({ speedMode })}
              initialPrompt={queuedPrompt}
              onClearInitialPrompt={() => setQueuedPrompt(null)}
            />
          )}

          {activeWorkspace === 'tasks' && (
            <TasksWorkspace
              tasks={tasks}
              selectedTaskId={selectedTaskId}
              onSelectTask={setSelectedTaskId}
              onTasksChange={setTasks}
              missions={missions}
              selectedMissionId={selectedMissionId}
              onSelectMission={setSelectedMissionId}
              onMissionsChange={setMissions}
              memories={memories}
              onMemoriesChange={setMemories}
              agents={agents}
              testRuns={testRuns}
              onTestRunsChange={setTestRuns}
              onRefreshData={() => void hydrateAll()}
              onOpenWorkspace={navigateWorkspace}
              deviceState={deviceState}
              onDeviceStateChange={setDeviceState}
              preferences={user.preferences}
              onUpdatePreferences={updatePreferences}
            />
          )}

          {activeWorkspace === 'documents' && (
            <DocumentsWorkspace documents={documents} onDocumentsChange={setDocuments} />
          )}

          {activeWorkspace === 'studio' && (
            <StudioWorkspace
              artifacts={studioArtifacts}
              onArtifactsChange={setStudioArtifacts}
              documents={documents}
              accentColor={user.preferences.accentColor || 'blue'}
            />
          )}

          {activeWorkspace === 'research' && (
            <ResearchWorkspace
              reports={reports}
              onReportsChange={setReports}
              onDocumentAdded={(doc) => setDocuments((prev) => [doc, ...prev])}
            />
          )}

          {activeWorkspace === 'projects' && (
            <ProjectsWorkspace
              projects={projects}
              toolchains={toolchains}
              onProjectsChange={setProjects}
              missions={missions}
              plugins={plugins}
              onOpenWorkspace={navigateWorkspace}
              onOpenMission={(missionId) => {
                setSelectedMissionId(missionId);
                navigateWorkspace('tasks');
              }}
            />
          )}

          {activeWorkspace === 'plugins' && (
            <PluginsWorkspace
              plugins={plugins}
              onPluginsChange={setPlugins}
              persistentEncryption={persistentPluginEncryption}
            />
          )}

          {activeWorkspace === 'self-build' && (
            <SelfBuildWorkspace
              proposals={proposals}
              onProposalsChange={setProposals}
              missions={missions}
              onOpenMission={(missionId) => {
                setSelectedMissionId(missionId);
                navigateWorkspace('tasks');
              }}
            />
          )}

          {activeWorkspace === 'registry' && (
            <RegistryWorkspace
              models={models}
              routing={routing}
              onModelsChange={setModels}
              onRoutingChange={setRouting}
              defaultModelId={user.preferences.defaultModelId}
              onSelectDefaultModel={(modelId) => updatePreferences({ defaultModelId: modelId })}
              integrations={integrations}
              auditLog={auditLog}
              gapMatrix={gapMatrix}
              updateStatus={updateStatus}
              onUpdateStatusChange={setUpdateStatus}
              onUserUpdated={setUser}
            />
          )}

          {activeWorkspace === 'settings' && (
            <SettingsWorkspace
              user={user}
              models={models}
              onUpdatePreferences={updatePreferences}
              wakeEnabled={wakeEnabled}
              wakeSupported={wakeSupported}
              onToggleWake={() => setWakeEnabled((v) => !v)}
              onOpenAuth={() => setAuthOpen(true)}
              onLogout={() => void handleLogout()}
            />
          )}
        </main>
      </div>

      <AssistantOverlay
        open={overlayOpen}
        onClose={() => setOverlayOpen(false)}
        assistantName={assistantName}
        offline={offline}
        documents={documents}
        onSubmitPrompt={(text) => {
          setQueuedPrompt(text);
          navigateWorkspace('chat');
        }}
        onExpandToChat={() => navigateWorkspace('chat')}
        onOpenWorkspace={navigateWorkspace}
        onRefreshData={() => void hydrateAll()}
        activeTask={activeTask}
        onPauseTask={(id) => void handleQuickTaskAction(id, 'pause')}
        onResumeTask={(id) => void handleQuickTaskAction(id, 'resume')}
        onInspectTask={(id) => {
          setSelectedTaskId(id);
          navigateWorkspace('tasks');
        }}
      />

      <VoiceCallModal
        open={voiceCallOpen}
        onClose={() => setVoiceCallOpen(false)}
        assistantName={assistantName}
        preferredUserName={preferredUserName}
        voiceName={user.preferences.voiceName || 'Zephyr'}
        onSelectVoice={(voiceName) => void updatePreferences({ voiceName })}
      />

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={(nextUser) => {
          setUser(nextUser);
          applyThemeAndAccent(nextUser.preferences.theme, nextUser.preferences.accentColor);
          void hydrateAll();
        }}
      />
    </div>
  );
}
