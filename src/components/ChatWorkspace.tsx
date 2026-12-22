import { useEffect, useRef, useState, type FormEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowRight,
  ArrowUp,
  Check,
  Download,
  ExternalLink,
  Mic,
  Phone,
  Plus,
  ShieldAlert,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  ChatMessage,
  ChatThread,
  DurableTask,
  ExecutionMode,
  HomeContextResponse,
  PermissionMode,
  SpeedMode,
  UserProfile,
  WorkspaceId,
} from '../types.ts';
import { apiFetch, buildHeaders, formatRelativeTime } from '../lib/api.ts';

interface ChatWorkspaceProps {
  threads: ChatThread[];
  activeThreadId: string | null;
  onSelectThread: (id: string | null) => void;
  onThreadsChanged: (threads: ChatThread[]) => void;
  onTaskCreated: (task: DurableTask) => void;
  onOpenTask: (taskId: string) => void;
  onOpenWorkspace: (ws: WorkspaceId) => void;
  onRefreshData: () => void;
  selectedModelId: string;
  assistantName: string;
  preferredUserName: string;
  onUserUpdated: (user: UserProfile) => void;
  onOpenVoiceCall: () => void;
  executionMode: ExecutionMode;
  permissionMode: PermissionMode;
  speedMode: SpeedMode;
  onChangeExecutionMode: (mode: ExecutionMode) => void;
  onChangePermissionMode: (mode: PermissionMode) => void;
  onChangeSpeedMode: (mode: SpeedMode) => void;
  initialPrompt?: string | null;
  onClearInitialPrompt?: () => void;
}

const GEO_CACHE_KEY = 'rare_cached_coords';

export function ChatWorkspace({
  threads,
  activeThreadId,
  onSelectThread,
  onThreadsChanged,
  onTaskCreated,
  onOpenTask,
  onOpenWorkspace,
  onRefreshData,
  selectedModelId,
  assistantName,
  preferredUserName,
  onUserUpdated,
  onOpenVoiceCall,
  executionMode,
  permissionMode,
  speedMode,
  onChangeExecutionMode,
  onChangePermissionMode,
  onChangeSpeedMode,
  initialPrompt,
  onClearInitialPrompt,
}: ChatWorkspaceProps) {
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [switchBanner, setSwitchBanner] = useState('');
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);
  const [recordingNote, setRecordingNote] = useState(false);
  const [transcribingNote, setTranscribingNote] = useState(false);
  const [homeContext, setHomeContext] = useState<HomeContextResponse | null>(null);
  const [loadingHome, setLoadingHome] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  const activeThread = threads.find((t) => t.id === activeThreadId) || null;
  const isHomeEmpty = !activeThread || activeThread.messages.length === 0;

  useEffect(() => {
    if (!isHomeEmpty) return;
    let cancelled = false;

    async function loadHome(lat?: number, lon?: number) {
      setLoadingHome(true);
      try {
        const params = new URLSearchParams({ hour: String(new Date().getHours()) });
        if (typeof lat === 'number' && typeof lon === 'number') {
          params.set('lat', String(lat));
          params.set('lon', String(lon));
        }
        const ctx = await apiFetch<HomeContextResponse>(`/api/home/context?${params.toString()}`);
        if (!cancelled) setHomeContext(ctx);
      } catch {
        // leave empty cleanly
      } finally {
        if (!cancelled) setLoadingHome(false);
      }
    }

    let cachedCoords: { lat: number; lon: number; ts: number } | null = null;
    try {
      const raw = localStorage.getItem(GEO_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { lat: number; lon: number; ts: number };
        if (Date.now() - parsed.ts < 30 * 60_000) cachedCoords = parsed;
      }
    } catch {
      // ignore storage errors
    }

    if (cachedCoords) {
      void loadHome(cachedCoords.lat, cachedCoords.lon);
    } else {
      void loadHome();
      if (typeof navigator !== 'undefined' && navigator.geolocation && navigator.permissions?.query) {
        navigator.permissions
          .query({ name: 'geolocation' as PermissionName })
          .then((status) => {
            if (status.state === 'granted' && !cancelled) {
              navigator.geolocation.getCurrentPosition(
                (pos) => {
                  const coords = {
                    lat: pos.coords.latitude,
                    lon: pos.coords.longitude,
                    ts: Date.now(),
                  };
                  try {
                    localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(coords));
                  } catch {
                    // ignore
                  }
                  if (!cancelled) void loadHome(coords.lat, coords.lon);
                },
                () => {},
                { timeout: 4000, maximumAge: 600_000 }
              );
            }
          })
          .catch(() => {});
      }
    }

    return () => {
      cancelled = true;
    };
  }, [isHomeEmpty, preferredUserName, assistantName]);

  useEffect(() => {
    if (initialPrompt && !streaming) {
      setInput(initialPrompt);
      onClearInitialPrompt?.();
    }
  }, [initialPrompt, streaming, onClearInitialPrompt]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeThread?.messages.length, streamingText]);

  const speechSupported =
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

  useEffect(() => {
    return () => {
      mediaRecRef.current?.stop();
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function toggleVoiceNoteTranscribe() {
    if (recordingNote) {
      if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
        mediaRecRef.current.stop();
      }
      setRecordingNote(false);
      return;
    }

    setError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      startDictation();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        const type = recorder.mimeType || 'audio/webm';
        const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
        const blob = new Blob(audioChunksRef.current, { type });
        if (blob.size === 0) return;

        setTranscribingNote(true);
        try {
          const formData = new FormData();
          formData.append('audio', blob, `chat-voice-${Date.now()}.${ext}`);
          const res = await apiFetch<{ text: string; modelUsed: string }>('/api/audio/transcribe', {
            method: 'POST',
            body: formData,
          });
          if (res.text) {
            setInput((prev) => `${prev ? `${prev} ` : ''}${res.text}`.trim());
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Voice transcription failed.');
        } finally {
          setTranscribingNote(false);
        }
      };

      recorder.start();
      setRecordingNote(true);
    } catch {
      startDictation();
    }
  }

  function startDictation() {
    if (!speechSupported || listening) return;
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) return;

    const rec = new SpeechRec() as {
      lang: string;
      interimResults: boolean;
      maxAlternatives: number;
      onresult: (e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    };
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput((prev) => `${prev ? `${prev} ` : ''}${transcript}`.trim());
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    try {
      rec.start();
    } catch {
      setListening(false);
    }
  }

  async function refreshThreads() {
    const data = await apiFetch<{ threads: ChatThread[] }>('/api/chat/threads');
    onThreadsChanged(data.threads);
  }

  async function handleNewThread() {
    setError('');
    onSelectThread(null);
  }

  async function handleDeleteThread(id: string) {
    try {
      await apiFetch(`/api/chat/threads/${id}`, { method: 'DELETE' });
      const next = threads.filter((t) => t.id !== id);
      onThreadsChanged(next);
      if (activeThreadId === id) {
        onSelectThread(next[0]?.id ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete conversation.');
    }
  }

  async function sendPrompt(textToSend: string) {
    const trimmed = textToSend.trim();
    if (!trimmed || streaming) return;

    setError('');
    setSwitchBanner('');
    setInput('');
    setStreaming(true);
    setStreamingText('');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders(),
        signal: controller.signal,
        body: JSON.stringify({
          threadId: activeThreadId ?? undefined,
          message: trimmed,
          modelId: selectedModelId,
          autoTaskMode: true,
          executionMode,
          permissionMode,
          speedMode,
        }),
      });

      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({ error: 'Streaming request failed.' }));
        throw new Error(body.error || 'Streaming request failed.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let createdThreadId = activeThreadId;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const chunk of events) {
          const lines = chunk.split('\n');
          let eventType = 'message';
          let dataRaw = '';
          for (const line of lines) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
          }
          if (!dataRaw) continue;
          const payload = JSON.parse(dataRaw) as Record<string, unknown>;
          if (eventType === 'thread') {
            createdThreadId = String(payload.threadId);
            onSelectThread(createdThreadId);
            const userMsg = payload.userMessage as ChatMessage;
            const exists = threads.some((t) => t.id === createdThreadId);
            if (exists) {
              onThreadsChanged(
                threads.map((t) =>
                  t.id === createdThreadId
                    ? { ...t, messages: [...t.messages, userMsg], updatedAt: userMsg.createdAt }
                    : t
                )
              );
            } else {
              onThreadsChanged([
                {
                  id: createdThreadId,
                  ownerId: '',
                  title: trimmed.slice(0, 56),
                  messages: [userMsg],
                  createdAt: userMsg.createdAt,
                  updatedAt: userMsg.createdAt,
                },
                ...threads,
              ]);
            }
          } else if (eventType === 'preferences_updated') {
            onUserUpdated(payload.user as UserProfile);
          } else if (eventType === 'model_switched') {
            setSwitchBanner(
              `Switched from ${String(payload.from)} to ${String(payload.to)} (${String(payload.reason || 'limit failover')}).`
            );
          } else if (eventType === 'task_created') {
            const created = payload.task as DurableTask;
            onTaskCreated(created);
          } else if (eventType === 'artifacts') {
            onRefreshData();
          } else if (eventType === 'delta') {
            setStreamingText((prev) => prev + String(payload.text || ''));
          } else if (eventType === 'error') {
            setError(String(payload.message || 'Upstream AI error.'));
          } else if (eventType === 'done') {
            await refreshThreads();
            if (createdThreadId) onSelectThread(createdThreadId);
          }
        }
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'Connection interrupted.');
      }
      await refreshThreads().catch(() => {});
    } finally {
      setStreaming(false);
      setStreamingText('');
      abortRef.current = null;
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void sendPrompt(input);
  }

  function handleStop() {
    abortRef.current?.abort();
  }

  async function handlePlanDecision(messageId: string, decision: 'approve' | 'cancel') {
    if (!activeThreadId) return;
    setActionBusyId(messageId);
    setError('');
    try {
      const res = await apiFetch<{ thread: ChatThread }>('/api/chat/execute-plan', {
        method: 'POST',
        body: JSON.stringify({ threadId: activeThreadId, messageId, decision }),
      });
      onThreadsChanged(threads.map((t) => (t.id === res.thread.id ? res.thread : t)));
      if (decision === 'approve') onRefreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not execute plan.');
    } finally {
      setActionBusyId(null);
    }
  }

  async function handlePermissionDecision(messageId: string, decision: 'allow' | 'deny' | 'allow_and_auto') {
    if (!activeThreadId) return;
    setActionBusyId(messageId);
    setError('');
    try {
      const res = await apiFetch<{ thread: ChatThread; user?: UserProfile }>('/api/chat/approve-action', {
        method: 'POST',
        body: JSON.stringify({ threadId: activeThreadId, messageId, decision }),
      });
      onThreadsChanged(threads.map((t) => (t.id === res.thread.id ? res.thread : t)));
      if (res.user) onUserUpdated(res.user);
      if (decision !== 'deny') onRefreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process approval.');
    } finally {
      setActionBusyId(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Secondary thread list (desktop) */}
      <div className="hidden w-60 shrink-0 flex-col border-r border-lab bg-lab-muted xl:flex">
        <div className="flex items-center justify-between px-4 py-3 border-b border-lab">
          <span className="text-xs font-semibold text-lab-muted">Conversations</span>
          <button
            type="button"
            onClick={handleNewThread}
            className="flex h-8 w-8 items-center justify-center rounded-md text-lab-muted hover-lab hover:text-lab"
            aria-label="New conversation"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {threads.length === 0 ? (
            <p className="px-2 py-6 text-xs text-lab-subtle">
              No saved threads yet. Start a message to create one.
            </p>
          ) : (
            threads.map((thread) => (
              <div
                key={thread.id}
                className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-sm transition-colors ${
 thread.id === activeThreadId
 ? 'bg-lab-surface text-lab border border-lab shadow-xs'
 : 'text-lab-muted hover-lab'
 }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectThread(thread.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <p className="truncate font-medium text-xs">{thread.title}</p>
                  <p className="mt-0.5 text-[11px] text-neutral-400 tabular-nums">
                    {formatRelativeTime(thread.updatedAt)}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteThread(thread.id)}
                  className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded opacity-0 text-neutral-400 transition-opacity hover:text-red-600 group-hover:opacity-100 focus-visible:opacity-100"
                  aria-label={`Delete ${thread.title}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main Chat Canvas */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <div className="mx-auto w-full max-w-3xl">
            {isHomeEmpty ? (
              <div className="flex min-h-[46vh] flex-col items-center justify-center px-4 text-center">
                {homeContext ? (
                  <div className="max-w-xl space-y-2.5">
                    <h1 className="font-display text-3xl font-bold tracking-tight text-lab sm:text-4xl">
                      {homeContext.greeting}
                    </h1>
                    <p className="text-sm text-lab-muted sm:text-base">
                      {homeContext.subline}
                    </p>
                  </div>
                ) : loadingHome ? (
                  <div className="space-y-3 w-full max-w-sm">
                    <div className="mx-auto h-7 w-3/4 rounded-lg bg-lab-muted" />
                    <div className="mx-auto h-4 w-1/2 rounded bg-lab-muted" />
                  </div>
                ) : (
                  <h1 className="font-display text-3xl font-bold tracking-tight text-lab sm:text-4xl">
                    {preferredUserName ? `Hello, ${preferredUserName}.` : assistantName}
                  </h1>
                )}
              </div>
            ) : (
              <div className="space-y-6 pb-8">
                {activeThread.messages.map((msg) => (
                  <article
                    key={msg.id}
                    className={msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
                  >
                    <div
                      className={
                        msg.role === 'user'
                          ? 'max-w-[85%] rounded-2xl bg-user-bubble px-4 py-3 text-sm leading-relaxed'
                          : 'w-full border-b border-lab/80 pb-5 text-sm leading-relaxed text-lab'
                      }
                    >
                      {msg.role === 'assistant' ? (
                        <>
                          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-lab-subtle">
                            <span className="font-semibold text-lab">{assistantName}</span>
                            {msg.modelUsed && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">{msg.modelUsed}</span>
                              </>
                            )}
                            {msg.taskCategory && msg.taskCategory !== 'chat' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="capitalize text-accent font-medium">{msg.taskCategory.replace('_', ' ')}</span>
                              </>
                            )}
                            {msg.switchedFrom && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-700 dark:text-amber-400">
                                  Auto-switched from {msg.switchedFrom}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{formatRelativeTime(msg.createdAt)}</span>
                            {msg.interrupted && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-700 dark:text-amber-400">Interrupted</span>
                              </>
                            )}
                          </div>
                          <div className="space-y-3 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_code]:rounded [&_code]:bg-lab-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-xs [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-lab-muted [&_pre]:border [&_pre]:border-lab [&_pre]:p-3 [&_pre]:text-lab">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.text}</ReactMarkdown>
                          </div>
                          {msg.linkedArtifacts && msg.linkedArtifacts.length > 0 && (
                            <div className="mt-4 space-y-2">
                              {msg.linkedArtifacts.map((art) => (
                                <div
                                  key={`${art.workspace}-${art.id}`}
                                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-lab bg-lab-surface px-4 py-3"
                                >
                                  <div className="min-w-0">
                                    <p className="truncate text-xs font-semibold text-lab">{art.title}</p>
                                    <p className="truncate text-[11px] text-lab-subtle">{art.subtitle}</p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {art.downloadUrl && (
                                      <a
                                        href={art.downloadUrl}
                                        className="bg-accent inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold"
                                      >
                                        <Download className="h-3.5 w-3.5" />
                                        <span>{art.downloadLabel || 'Download'}</span>
                                      </a>
                                    )}
                                    {art.secondaryDownloadUrl && (
                                      <a
                                        href={art.secondaryDownloadUrl}
                                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab-strong bg-lab-surface px-2.5 text-xs font-semibold text-lab hover-lab"
                                      >
                                        <Download className="h-3.5 w-3.5" />
                                        <span>{art.secondaryDownloadLabel}</span>
                                      </a>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => onOpenWorkspace(art.workspace)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab px-2.5 text-xs font-medium text-lab hover-lab"
                                    >
                                      <ExternalLink className="h-3.5 w-3.5" />
                                      <span>Open</span>
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                          {msg.executionPlan && (
                            <div className="mt-4 rounded-xl border border-accent/40 bg-lab-surface p-4 space-y-3">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="text-xs font-semibold text-lab">{msg.executionPlan.title}</p>
                                  <p className="mt-0.5 text-[11px] text-lab-subtle">{msg.executionPlan.summary}</p>
                                </div>
                                <span className="text-[11px] font-medium uppercase tracking-wide text-lab-muted">
                                  {msg.executionPlan.status}
                                </span>
                              </div>
                              {msg.executionPlan.status === 'pending' && (
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <button
                                    type="button"
                                    disabled={actionBusyId === msg.id}
                                    onClick={() => void handlePlanDecision(msg.id, 'approve')}
                                    className="bg-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold disabled:opacity-50"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                    <span>{actionBusyId === msg.id ? 'Running...' : 'Approve & run'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={actionBusyId === msg.id}
                                    onClick={() => void handlePlanDecision(msg.id, 'cancel')}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab px-3 text-xs font-medium text-lab-muted hover-lab"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                    <span>Cancel</span>
                                  </button>
                                </div>
                              )}
                              {msg.executionPlan.resultNote && (
                                <p className="text-[11px] text-lab-subtle">{msg.executionPlan.resultNote}</p>
                              )}
                            </div>
                          )}
                          {msg.permissionRequest && (
                            <div className={`mt-4 rounded-xl border p-4 space-y-3 ${
                              msg.permissionRequest.sensitive
                                ? 'border-amber-500/50 bg-amber-500/5'
                                : 'border-lab-strong bg-lab-surface'
                            }`}>
                              <div className="flex items-start gap-2.5">
                                <ShieldAlert className={`mt-0.5 h-4 w-4 shrink-0 ${
                                  msg.permissionRequest.sensitive ? 'text-amber-500' : 'text-accent'
                                }`} />
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-semibold text-lab">{msg.permissionRequest.title}</p>
                                  <p className="mt-0.5 text-xs text-lab-muted">{msg.permissionRequest.detail}</p>
                                </div>
                                <span className="text-[11px] font-medium uppercase tracking-wide text-lab-subtle">
                                  {msg.permissionRequest.status}
                                </span>
                              </div>
                              {msg.permissionRequest.status === 'pending' && (
                                <div className="flex flex-wrap items-center gap-2 pt-1">
                                  <button
                                    type="button"
                                    disabled={actionBusyId === msg.id}
                                    onClick={() => void handlePermissionDecision(msg.id, 'allow')}
                                    className="bg-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold disabled:opacity-50"
                                  >
                                    <Check className="h-3.5 w-3.5" />
                                    <span>{actionBusyId === msg.id ? 'Running...' : 'Allow once'}</span>
                                  </button>
                                  {!msg.permissionRequest.sensitive && (
                                    <button
                                      type="button"
                                      disabled={actionBusyId === msg.id}
                                      onClick={() => void handlePermissionDecision(msg.id, 'allow_and_auto')}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-medium text-lab hover-lab"
                                    >
                                      <span>Allow &amp; switch to Auto</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={actionBusyId === msg.id}
                                    onClick={() => void handlePermissionDecision(msg.id, 'deny')}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab px-3 text-xs font-medium text-lab-muted hover-lab"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                    <span>Deny</span>
                                  </button>
                                </div>
                              )}
                              {msg.permissionRequest.resultNote && (
                                <p className="text-[11px] text-lab-subtle">{msg.permissionRequest.resultNote}</p>
                              )}
                            </div>
                          )}
                          {msg.linkedTaskId && (
                            <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-lab bg-lab-muted px-4 py-3">
                              <div className="text-xs text-lab-muted">
                                <span className="font-semibold text-lab">
                                  Durable task queued
                                </span>
                                <span className="mx-1.5" aria-hidden="true">·</span>
                                <span className="font-mono">{msg.linkedTaskId}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => onOpenTask(msg.linkedTaskId!)}
                                className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium transition-colors whitespace-nowrap"
                              >
                                <span>Inspect &amp; run</span>
                                <ArrowRight className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="whitespace-pre-wrap">{msg.text}</p>
                      )}
                    </div>
                  </article>
                ))}

                {streaming && (
                  <article className="w-full border-b border-lab/80 pb-5 text-sm leading-relaxed text-lab">
                    <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-lab-subtle">
                      <span className="font-semibold text-lab">{assistantName}</span>
                      <span aria-hidden="true">·</span>
                      <span>Generating response...</span>
                    </div>
                    {switchBanner && (
                      <p className="mb-2 text-xs text-amber-700 dark:text-amber-400">{switchBanner}</p>
                    )}
                    {streamingText ? (
                      <div className="space-y-2 whitespace-pre-wrap">{streamingText}</div>
                    ) : (
                      <div className="space-y-2 py-1">
                        <div className="h-3 w-3/5 rounded bg-neutral-200 dark:bg-neutral-800" />
                        <div className="h-3 w-2/5 rounded bg-neutral-200 dark:bg-neutral-800" />
                      </div>
                    )}
                  </article>
                )}

                <div ref={endRef} />
              </div>
            )}
          </div>
        </div>

        {/* Bottom-left compact learned suggestions (home screen only) */}
        {isHomeEmpty && homeContext && homeContext.suggestions.length > 0 && (
          <div className="px-4 pb-2 sm:px-8">
            <div className="mx-auto flex w-full max-w-3xl justify-start">
              <div className="flex max-w-md flex-col items-start gap-1">
                {homeContext.suggestions.slice(0, 4).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendPrompt(prompt)}
                    className="group flex items-center gap-2 rounded-lg border border-lab bg-lab-surface/80 px-2.5 py-1.5 text-left text-xs text-lab-muted transition-colors hover-lab hover:text-lab"
                  >
                    <span className="truncate">{prompt}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 opacity-60 group-hover:opacity-100" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Composer */}
        <div className="border-t border-lab bg-lab-shell px-4 py-3 pb-4 sm:px-8">
          <div className="mx-auto w-full max-w-3xl">
            {error && (
              <p className="mb-2 text-xs text-red-700 dark:text-red-400" role="alert">
                {error}
              </p>
            )}
            {(recordingNote || transcribingNote) && (
              <p className="mb-2 text-xs text-accent font-medium">
                {recordingNote
                  ? 'Recording — tap stop to transcribe.'
                  : 'Transcribing…'}
              </p>
            )}
            <form onSubmit={handleSubmit} className="flex items-end gap-2">
              <div className="flex flex-1 items-end rounded-xl border border-lab-strong bg-lab-surface px-3 py-2 focus-within-accent">
                <textarea
                  rows={1}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void sendPrompt(input);
                    }
                  }}
                  placeholder={`Message ${assistantName}...`}
                  className="max-h-32 min-h-[28px] w-full resize-none bg-transparent text-sm text-lab placeholder:text-lab-subtle outline-none"
                />
                <button
                  type="button"
                  disabled={transcribingNote}
                  onClick={() => void toggleVoiceNoteTranscribe()}
                  aria-label={recordingNote ? 'Stop recording and transcribe' : 'Record voice message to transcribe'}
                  title={recordingNote ? 'Stop & transcribe' : 'Record & transcribe voice note'}
                  className={`ml-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-40 ${
 recordingNote
 ? 'bg-red-600 text-white'
 : listening
 ? 'bg-accent'
 : 'text-lab-subtle hover-lab hover:text-lab'
 }`}
                >
                  {recordingNote ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={onOpenVoiceCall}
                  aria-label={`Start live voice call with ${assistantName}`}
                  title={`Live Voice Call with ${assistantName}`}
                  className="ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                >
                  <Phone className="h-4 w-4" />
                </button>
              </div>

              {streaming ? (
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Stop generating"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-neutral-900 text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
                >
                  <Square className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim()}
                  aria-label="Send message"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ArrowUp className="h-5 w-5" />
                </button>
              )}
            </form>
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-lab-subtle">
              <div className="flex flex-wrap items-center gap-1.5">
                {/* Plan / Work mode toggle */}
                <div className="inline-flex rounded-lg border border-lab bg-lab-surface p-0.5" role="group" aria-label="Execution mode">
                  {(['plan', 'work'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => onChangeExecutionMode(m)}
                      title={m === 'plan' ? 'Show a plan before running actions' : 'Execute tasks directly'}
                      className={`h-6 rounded-md px-2 text-[11px] font-medium capitalize transition-colors ${
                        executionMode === m ? 'bg-accent' : 'text-lab-muted hover:text-lab'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>

                {/* Ask / Auto permission mode toggle */}
                <div className="inline-flex rounded-lg border border-lab bg-lab-surface p-0.5" role="group" aria-label="Permission mode">
                  {(['ask', 'auto'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => onChangePermissionMode(m)}
                      title={
                        m === 'ask'
                          ? 'Ask permission before every action'
                          : 'Run routine tasks automatically; ask only for critical/sensitive actions'
                      }
                      className={`h-6 rounded-md px-2 text-[11px] font-medium capitalize transition-colors ${
                        permissionMode === m ? 'bg-accent' : 'text-lab-muted hover:text-lab'
                      }`}
                    >
                      {m === 'ask' ? 'Ask' : 'Auto'}
                    </button>
                  ))}
                </div>

                {/* Speed mode toggle */}
                <div className="inline-flex rounded-lg border border-lab bg-lab-surface p-0.5" role="group" aria-label="Thinking speed">
                  {(['fast', 'balanced', 'deep'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => onChangeSpeedMode(m)}
                      title={
                        m === 'fast'
                          ? 'Fastest responses'
                          : m === 'balanced'
                          ? 'Balanced speed & reasoning'
                          : 'Deeper reasoning'
                      }
                      className={`inline-flex h-6 items-center gap-0.5 rounded-md px-2 text-[11px] font-medium capitalize transition-colors ${
                        speedMode === m ? 'bg-accent' : 'text-lab-muted hover:text-lab'
                      }`}
                    >
                      {m === 'fast' && <Zap className="h-2.5 w-2.5" />}
                      <span>{m}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="hidden font-mono sm:inline">{selectedModelId}</span>
                {activeThread && (
                  <button
                    type="button"
                    onClick={handleNewThread}
                    className="font-medium text-lab-muted hover:text-lab"
                  >
                    New chat
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
