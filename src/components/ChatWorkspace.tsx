import { useEffect, useRef, useState, type FormEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  History,
  Link2,
  Mic,
  MoreVertical,
  Pause,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Reply,
  RotateCcw,
  Share2,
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
  MissionRun,
  ModelCapabilityEntry,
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
  missions: MissionRun[];
  onMissionCreated: (mission: MissionRun) => void;
  onMissionUpdated: (mission: MissionRun) => void;
  onOpenTask: (taskId: string) => void;
  onOpenMission: (missionId: string) => void;
  onOpenWorkspace: (ws: WorkspaceId) => void;
  onRefreshData: () => void;
  models: ModelCapabilityEntry[];
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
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
  missions,
  onMissionCreated,
  onMissionUpdated,
  onOpenTask,
  onOpenMission,
  onOpenWorkspace,
  onRefreshData,
  models,
  selectedModelId,
  onSelectModel,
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
  const [lastVoiceRaw, setLastVoiceRaw] = useState<string | null>(null);
  const [voiceLearnedNote, setVoiceLearnedNote] = useState('');
  const [homeContext, setHomeContext] = useState<HomeContextResponse | null>(null);
  const [loadingHome, setLoadingHome] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [threadsDrawerOpen, setThreadsDrawerOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [liveModels, setLiveModels] = useState<ModelCapabilityEntry[]>(models);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<{ id: string; role: 'user' | 'assistant'; text: string } | null>(null);
  const [actionNotice, setActionNotice] = useState<{ text: string; openDocs?: boolean } | null>(null);
  const [sharingBusy, setSharingBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const modelPickerRef = useRef<HTMLDivElement | null>(null);
  const chatMenuRef = useRef<HTMLDivElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    setLiveModels(models);
  }, [models]);

  async function refreshLiveModels() {
    try {
      const data = await apiFetch<{ models: ModelCapabilityEntry[] }>('/api/models');
      if (Array.isArray(data.models)) setLiveModels(data.models);
    } catch {
      // Keep last known model list
    }
  }

  useEffect(() => {
    if (modelPickerOpen) {
      setClockTick(Date.now());
      void refreshLiveModels();
    }
  }, [modelPickerOpen]);

  const activeThread = threads.find((t) => t.id === activeThreadId) || null;
  const isHomeEmpty = !activeThread || activeThread.messages.length === 0;
  const chatModels = liveModels.filter((m) => m.modality === 'chat' && m.enabledByPolicy && m.configured);
  const limitedChatModels = chatModels.filter((m) => m.health === 'limit_reached');
  const activeModelObj = liveModels.find((m) => m.id === selectedModelId);
  const activeModelLabel = selectedModelId === 'auto' ? 'Auto (Best Free)' : activeModelObj?.label || selectedModelId;

  useEffect(() => {
    if (!modelPickerOpen && limitedChatModels.length === 0) return;
    const id = window.setInterval(() => setClockTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [modelPickerOpen, limitedChatModels.length]);

  function formatResetRemaining(isoUntil?: string): { shortLabel: string; fullLabel: string } | null {
    if (!isoUntil) return null;
    const targetMs = new Date(isoUntil).getTime();
    if (!Number.isFinite(targetMs)) return null;
    const diffMs = targetMs - clockTick;
    if (diffMs <= 0) return { shortLabel: 'Ready', fullLabel: 'Reset complete — ready to retry' };
    const totalMins = Math.max(1, Math.ceil(diffMs / 60_000));
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    const timeStr = new Date(targetMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const dur = hrs > 0 ? `${hrs}h${mins > 0 ? ` ${mins}m` : ''}` : `${mins}m`;
    return {
      shortLabel: hrs > 0 ? `${hrs}h` : `${mins}m`,
      fullLabel: `Resets in ~${dur} (${timeStr})`,
    };
  }

  const activeResetInfo =
    activeModelObj?.health === 'limit_reached'
      ? formatResetRemaining(activeModelObj.limitExhaustedUntil)
      : null;

  useEffect(() => {
    if (!modelPickerOpen && !chatMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(ev.target as Node)) {
        setModelPickerOpen(false);
      }
      if (chatMenuRef.current && !chatMenuRef.current.contains(ev.target as Node)) {
        setChatMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setModelPickerOpen(false);
        setChatMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [modelPickerOpen, chatMenuOpen]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  function showNotice(text: string, openDocs = false) {
    setActionNotice({ text, openDocs });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setActionNotice(null), openDocs ? 6500 : 2800);
  }

  async function copyTextSafe(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below
    }
    try {
      const el = document.createElement('textarea');
      el.value = text;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }

  async function handleCopyMessage(msg: ChatMessage) {
    const ok = await copyTextSafe(msg.text);
    if (ok) {
      setCopiedMsgId(msg.id);
      window.setTimeout(() => setCopiedMsgId((curr) => (curr === msg.id ? null : curr)), 1800);
      showNotice('Copied to clipboard.');
    } else {
      setError('Could not copy message text.');
    }
  }

  async function handleShareMessage(msg: ChatMessage) {
    const title = msg.role === 'user' ? 'Message' : `${assistantName} response`;
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title, text: msg.text });
        return;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
    const ok = await copyTextSafe(msg.text);
    showNotice(ok ? 'Message copied for sharing.' : 'Could not share message.');
  }

  async function handleDeleteMessage(msgId: string) {
    if (!activeThread) return;
    setError('');
    try {
      const data = await apiFetch<{ ok: boolean; thread: ChatThread }>(
        `/api/chat/threads/${activeThread.id}/messages/${msgId}`,
        { method: 'DELETE' }
      );
      onThreadsChanged(threads.map((t) => (t.id === activeThread.id ? data.thread : t)));
      if (replyTo?.id === msgId) setReplyTo(null);
      showNotice('Message deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete message.');
    }
  }

  function handleReplyMessage(msg: ChatMessage) {
    const snippet = msg.text.replace(/\s+/g, ' ').trim().slice(0, 180);
    setReplyTo({ id: msg.id, role: msg.role, text: snippet });
    textareaRef.current?.focus();
  }

  async function handleResendUserMessage(msg: ChatMessage) {
    if (streaming) return;
    await sendPrompt(msg.text, true);
  }

  async function handleRegenerateAssistant(msgIndex: number) {
    if (!activeThread || streaming) return;
    for (let i = msgIndex - 1; i >= 0; i -= 1) {
      if (activeThread.messages[i].role === 'user') {
        await sendPrompt(activeThread.messages[i].text, true);
        return;
      }
    }
    showNotice('No preceding prompt found to regenerate.');
  }

  async function handleShareThreadLink() {
    if (!activeThread || activeThread.messages.length === 0 || sharingBusy) return;
    setSharingBusy(true);
    setChatMenuOpen(false);
    setError('');
    try {
      const data = await apiFetch<{ shareId: string; url: string }>(
        `/api/chat/threads/${activeThread.id}/share`,
        { method: 'POST' }
      );
      const fullUrl = new URL(data.url, window.location.origin).toString();
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: activeThread.title, url: fullUrl });
          showNotice('Share link ready.');
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
        }
      }
      const ok = await copyTextSafe(fullUrl);
      showNotice(ok ? 'Chat share link copied.' : `Share link created: ${fullUrl}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create share link.');
    } finally {
      setSharingBusy(false);
    }
  }

  async function handleShareThreadAsDocument() {
    if (!activeThread || activeThread.messages.length === 0 || sharingBusy) return;
    setSharingBusy(true);
    setChatMenuOpen(false);
    setError('');
    try {
      const data = await apiFetch<{ document: { id: string; title: string } }>(
        `/api/chat/threads/${activeThread.id}/export-document`,
        { method: 'POST' }
      );
      onRefreshData();
      showNotice(`Saved "${data.document.title}" to Documents.`, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export chat as document.');
    } finally {
      setSharingBusy(false);
    }
  }

  // Live poll running missions visible inside the active thread
  useEffect(() => {
    if (!activeThread) return;
    const activeIds = activeThread.messages
      .map((m) => m.linkedMissionId)
      .filter((id): id is string => Boolean(id))
      .filter((id) => {
        const found = missions.find((ms) => ms.id === id);
        return !found || ['queued', 'planning', 'running'].includes(found.status);
      });
    if (activeIds.length === 0) return;

    const timer = window.setInterval(() => {
      for (const id of activeIds) {
        void apiFetch<{ mission: MissionRun }>(`/api/missions/${id}`)
          .then((res) => {
            onMissionUpdated(res.mission);
            if (['succeeded', 'partially_completed', 'failed'].includes(res.mission.status)) {
              onRefreshData();
            }
          })
          .catch(() => {});
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeThread, missions, onMissionUpdated, onRefreshData]);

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
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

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
          const res = await apiFetch<{
            text: string;
            rawText?: string;
            appliedCorrections?: Array<{ fromPhrase: string; toPhrase: string }>;
            modelUsed: string;
          }>('/api/audio/transcribe', {
            method: 'POST',
            body: formData,
          });
          if (res.text) {
            setInput((prev) => `${prev ? `${prev} ` : ''}${res.text}`.trim());
            setLastVoiceRaw(res.text);
            setVoiceLearnedNote(
              res.appliedCorrections && res.appliedCorrections.length > 0
                ? `Applied ${res.appliedCorrections.length} learned speech fix(es). Edit any word before sending to teach Rare.`
                : 'Voice transcribed. Edit any word before sending and Rare will learn it.'
            );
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
        void apiFetch<{ text: string; applied: Array<{ fromPhrase: string; toPhrase: string }> }>(
          '/api/speech-profile/apply',
          { method: 'POST', body: JSON.stringify({ text: transcript, trackTranscription: true }) }
        )
          .then((res) => {
            const finalText = res.text || transcript;
            setInput((prev) => `${prev ? `${prev} ` : ''}${finalText}`.trim());
            setLastVoiceRaw(finalText);
            setVoiceLearnedNote(
              res.applied.length > 0
                ? `Applied ${res.applied.length} learned speech fix(es).`
                : 'Dictated. Edit any word before sending to teach Rare.'
            );
          })
          .catch(() => {
            setInput((prev) => `${prev ? `${prev} ` : ''}${transcript}`.trim());
            setLastVoiceRaw(transcript);
          });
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
    setReplyTo(null);
    if (selectedModelId !== 'auto') {
      onSelectModel('auto');
    }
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

  async function sendPrompt(textToSend: string, skipReplyQuote = false) {
    const rawTrimmed = textToSend.trim();
    if (!rawTrimmed || streaming) return;
    const activeReply = !skipReplyQuote ? replyTo : null;
    const trimmed = activeReply
      ? `> Replying to ${activeReply.role === 'user' ? 'previous message' : assistantName}: "${activeReply.text}"\n\n${rawTrimmed}`
      : rawTrimmed;

    // Silently learn any edits the user made to a voice transcript before sending
    if (lastVoiceRaw && lastVoiceRaw.trim() !== rawTrimmed) {
      const rawSnapshot = lastVoiceRaw;
      setLastVoiceRaw(null);
      setVoiceLearnedNote('');
      void apiFetch<{ learnedPairs: Array<{ fromPhrase: string; toPhrase: string }> }>(
        '/api/speech-profile/corrections',
        {
          method: 'POST',
          body: JSON.stringify({
            rawText: rawSnapshot,
            correctedText: rawTrimmed,
            context: 'chat',
          }),
        }
      ).catch(() => {});
    } else if (lastVoiceRaw) {
      setLastVoiceRaw(null);
      setVoiceLearnedNote('');
    }

    setError('');
    setSwitchBanner('');
    setInput('');
    if (!skipReplyQuote) setReplyTo(null);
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
            void refreshLiveModels();
          } else if (eventType === 'task_created') {
            const created = payload.task as DurableTask;
            onTaskCreated(created);
          } else if (eventType === 'mission_created') {
            const created = payload.mission as MissionRun;
            onMissionCreated(created);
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

  async function handleMissionQuickControl(missionId: string, action: 'pause' | 'resume' | 'cancel') {
    setActionBusyId(missionId);
    try {
      const res = await apiFetch<{ mission: MissionRun }>(`/api/missions/${missionId}/${action}`, { method: 'POST' });
      onMissionUpdated(res.mission);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update mission.');
    } finally {
      setActionBusyId(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      {/* Secondary thread list (desktop >= xl) */}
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
                  <p className="mt-0.5 text-[11px] text-lab-subtle tabular-nums">
                    {formatRelativeTime(thread.updatedAt)}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteThread(thread.id)}
                  className="ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded opacity-70 xl:opacity-0 text-lab-subtle transition-opacity hover:text-red-600 xl:group-hover:opacity-100 focus-visible:opacity-100"
                  aria-label={`Delete ${thread.title}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Responsive Conversations Drawer (mobile, tablet, laptops < xl) */}
      {threadsDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Conversation history"
        >
          <button
            type="button"
            aria-label="Close conversation history"
            onClick={() => setThreadsDrawerOpen(false)}
            className="fixed inset-0 bg-black/45 backdrop-blur-xs"
          />
          <div className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-lab bg-lab-shell shadow-2xl">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-lab px-4">
              <span className="text-sm font-semibold text-lab">Conversations</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    void handleNewThread();
                    setThreadsDrawerOpen(false);
                  }}
                  aria-label="New conversation"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-lab-muted hover-lab hover:text-lab"
                >
                  <Plus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setThreadsDrawerOpen(false)}
                  aria-label="Close conversations"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-lab-subtle hover-lab hover:text-lab"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
              {threads.length === 0 ? (
                <p className="px-2 py-6 text-xs text-lab-subtle">
                  No saved threads yet. Start a message to create one.
                </p>
              ) : (
                threads.map((thread) => (
                  <div
                    key={thread.id}
                    className={`flex items-center justify-between rounded-lg px-2.5 py-2 text-sm transition-colors ${
                      thread.id === activeThreadId
                        ? 'bg-lab-surface text-lab border border-lab shadow-xs'
                        : 'text-lab-muted hover-lab'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectThread(thread.id);
                        setThreadsDrawerOpen(false);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="truncate font-medium text-xs">{thread.title}</p>
                      <p className="mt-0.5 text-[11px] text-lab-subtle tabular-nums">
                        {formatRelativeTime(thread.updatedAt)}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteThread(thread.id)}
                      className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded text-lab-subtle hover:text-red-600"
                      aria-label={`Delete ${thread.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Chat Canvas */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Thread header bar visible on all screens so top-right ... menu is always reachable */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-lab bg-lab-shell/70 px-3 py-1.5 sm:px-6">
          <div className="flex items-center gap-2 xl:hidden">
            <button
              type="button"
              onClick={() => setThreadsDrawerOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-lab bg-lab-surface px-2.5 text-xs font-medium text-lab-muted hover-lab hover:text-lab"
            >
              <History className="h-3.5 w-3.5" />
              <span>History</span>
              {threads.length > 0 && (
                <span className="font-mono text-[11px] text-lab-subtle tabular-nums">
                  ({threads.length})
                </span>
              )}
            </button>
          </div>
          <p className="min-w-0 flex-1 truncate text-center xl:text-left text-xs font-medium text-lab-subtle">
            {activeThread ? activeThread.title : assistantName}
          </p>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleNewThread()}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab bg-lab-surface px-2.5 text-xs font-medium text-lab-muted hover-lab hover:text-lab whitespace-nowrap xl:hidden"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
            <div ref={chatMenuRef} className="relative">
              <button
                type="button"
                disabled={!activeThread || activeThread.messages.length === 0 || sharingBusy}
                onClick={() => setChatMenuOpen((v) => !v)}
                aria-label="Conversation options"
                title="Share conversation"
                aria-expanded={chatMenuOpen}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-lab bg-lab-surface text-lab-muted transition-colors hover-lab hover:text-lab disabled:opacity-40"
              >
                <MoreVertical className="h-4 w-4" />
              </button>
              {chatMenuOpen && (
                <div
                  role="menu"
                  aria-label="Share conversation options"
                  className="absolute right-0 top-full z-40 mt-1.5 w-56 rounded-xl border border-lab-strong bg-lab-surface p-1.5 shadow-2xl"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleShareThreadLink()}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-lab hover-lab"
                  >
                    <Link2 className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <div className="min-w-0">
                      <p className="font-semibold text-lab">Share as link</p>
                      <p className="text-[10px] text-lab-subtle">Copy a read-only chat link</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleShareThreadAsDocument()}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-lab hover-lab"
                  >
                    <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <div className="min-w-0">
                      <p className="font-semibold text-lab">Share as document</p>
                      <p className="text-[10px] text-lab-subtle">Save full chat into Documents</p>
                    </div>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-1 flex-col overflow-y-auto px-3 py-5 sm:px-8 sm:py-6">
          <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col">
            {isHomeEmpty ? (
              <div className="my-auto flex flex-col items-center justify-center px-3 py-6 text-center">
                {homeContext ? (
                  <div className="max-w-xl space-y-2.5">
                    <h1 className="font-display text-2xl font-bold tracking-tight text-lab sm:text-4xl">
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
                  <h1 className="font-display text-2xl font-bold tracking-tight text-lab sm:text-4xl">
                    {preferredUserName ? `Hello, ${preferredUserName}.` : assistantName}
                  </h1>
                )}
              </div>
            ) : (
              <div className="space-y-6 pb-8">
                {activeThread.messages.map((msg, msgIndex) => (
                  <article
                    key={msg.id}
                    className={msg.role === 'user' ? 'flex flex-col items-end' : 'flex flex-col items-start'}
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
                          {msg.citations && msg.citations.length > 0 && (
                            <div className="mt-3 border-t border-lab pt-2.5">
                              <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-lab-subtle">
                                Sources
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {msg.citations.slice(0, 6).map((c) => (
                                  <a
                                    key={c.url}
                                    href={c.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-md border border-lab bg-lab-muted px-2 py-1 text-[11px] text-lab-muted hover:text-accent hover:border-accent"
                                  >
                                    <span className="truncate">{c.title || c.domain || c.url}</span>
                                  </a>
                                ))}
                              </div>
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
                          {msg.linkedMissionId && (() => {
                            const m = missions.find((ms) => ms.id === msg.linkedMissionId);
                            if (!m) {
                              return (
                                <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-lab bg-lab-muted px-4 py-3">
                                  <span className="font-mono text-xs text-lab-muted">Mission {msg.linkedMissionId}</span>
                                  <button
                                    type="button"
                                    onClick={() => onOpenMission(msg.linkedMissionId!)}
                                    className="flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold"
                                  >
                                    <span>Inspect DAG</span>
                                    <ArrowRight className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              );
                            }
                            const doneCount = m.nodes.filter((n) => n.status === 'succeeded').length;
                            const isActive = ['queued', 'planning', 'running'].includes(m.status);
                            return (
                              <div className="mt-4 rounded-xl border border-accent/35 bg-lab-surface p-4 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-lab">
                                      Autonomous Mission · <span className="capitalize">{m.status.replace(/_/g, ' ')}</span>
                                    </p>
                                    <p className="mt-0.5 text-[11px] text-lab-subtle font-mono tabular-nums">
                                      {doneCount}/{m.nodes.length} nodes · {m.teamStrategy.activeAgentIds.length} agents · {m.parallelBatches.filter((b) => b.length > 1).length} parallel batch(es)
                                    </p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {isActive && (
                                      <button
                                        type="button"
                                        disabled={actionBusyId === m.id}
                                        onClick={() => void handleMissionQuickControl(m.id, 'pause')}
                                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab px-2.5 text-xs font-medium text-lab hover-lab"
                                      >
                                        <Pause className="h-3 w-3" />
                                        <span>Pause</span>
                                      </button>
                                    )}
                                    {m.status === 'paused' && (
                                      <button
                                        type="button"
                                        disabled={actionBusyId === m.id}
                                        onClick={() => void handleMissionQuickControl(m.id, 'resume')}
                                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab px-2.5 text-xs font-medium text-lab hover-lab"
                                      >
                                        <Play className="h-3 w-3" />
                                        <span>Resume</span>
                                      </button>
                                    )}
                                    {!['succeeded', 'cancelled', 'failed'].includes(m.status) && (
                                      <button
                                        type="button"
                                        disabled={actionBusyId === m.id}
                                        onClick={() => void handleMissionQuickControl(m.id, 'cancel')}
                                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-lab px-2.5 text-xs font-medium text-red-600 hover:bg-red-500/10"
                                      >
                                        <Square className="h-3 w-3" />
                                        <span>Stop</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => onOpenMission(m.id)}
                                      className="bg-accent inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
                                    >
                                      <span>Inspect DAG</span>
                                      <ArrowRight className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                                {m.nodes.length > 0 && (
                                  <div className="space-y-1.5 border-t border-lab pt-2.5">
                                    {m.nodes.slice(0, 8).map((node) => {
                                      const inParallel = m.parallelBatches.some((b) => b.length > 1 && b.includes(node.id));
                                      return (
                                        <div
                                          key={node.id}
                                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-lab-muted px-2.5 py-1.5 text-[11px]"
                                        >
                                          <div className="min-w-0 flex-1">
                                            <span className="font-semibold text-lab">{node.agentName}</span>
                                            <span className="mx-1.5 text-lab-subtle">·</span>
                                            <span className="text-lab-muted truncate">{node.title}</span>
                                            {inParallel && (
                                              <span className="ml-1.5 font-mono text-[10px] text-accent">parallel</span>
                                            )}
                                          </div>
                                          <span className={`shrink-0 font-mono text-[10px] uppercase ${
                                            node.status === 'succeeded'
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : node.status === 'failed'
                                              ? 'text-red-600 dark:text-red-400'
                                              : node.status === 'running' || node.status === 'reviewing'
                                              ? 'text-accent font-semibold'
                                              : 'text-lab-subtle'
                                          }`}>
                                            {node.status}
                                          </span>
                                        </div>
                                      );
                                    })}
                                    {m.messages.length > 0 && (
                                      <p className="pt-1 text-[11px] text-lab-subtle truncate">
                                        Latest: <span className="font-medium text-lab-muted">{m.messages[m.messages.length - 1].fromAgentName}:</span>{' '}
                                        {m.messages[m.messages.length - 1].content}
                                      </p>
                                    )}
                                  </div>
                                )}
                                {m.qaReport && (
                                  <p className="text-xs text-lab-muted">
                                    QA: {m.qaReport.summary}
                                  </p>
                                )}
                                {m.linkedArtifacts.length > 0 && (
                                  <div className="flex flex-wrap gap-2 pt-1">
                                    {m.linkedArtifacts.map((art) => (
                                      <div key={`${art.workspace}-${art.id}`} className="flex items-center gap-2 rounded-lg border border-lab bg-lab-muted px-2.5 py-1.5 text-xs">
                                        <span className="max-w-[160px] truncate font-medium text-lab">{art.title}</span>
                                        <button
                                          type="button"
                                          onClick={() => onOpenWorkspace(art.workspace)}
                                          className="font-medium text-accent hover:underline"
                                        >
                                          Open
                                        </button>
                                        {art.downloadUrl && (
                                          <a href={art.downloadUrl} className="font-semibold text-accent hover:underline">
                                            {art.downloadLabel || 'Download'}
                                          </a>
                                        )}
                                        {art.secondaryDownloadUrl && (
                                          <a href={art.secondaryDownloadUrl} className="font-semibold text-accent hover:underline">
                                            {art.secondaryDownloadLabel}
                                          </a>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </>
                      ) : (
                        <p className="whitespace-pre-wrap">{msg.text}</p>
                      )}
                    </div>
                    {msg.role === 'user' ? (
                      <div className="mt-1.5 flex items-center gap-1 text-lab-subtle">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg)}
                          title="Copy message"
                          aria-label="Copy message"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-lab"
                        >
                          {copiedMsgId === msg.id ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleShareMessage(msg)}
                          title="Share message"
                          aria-label="Share message"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-lab"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={streaming}
                          onClick={() => void handleResendUserMessage(msg)}
                          title="Resend message"
                          aria-label="Resend message"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-lab disabled:opacity-40"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteMessage(msg.id)}
                          title="Delete message"
                          aria-label="Delete message"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="mt-2 flex items-center gap-1 text-lab-subtle">
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(msg)}
                          title="Copy response"
                          aria-label="Copy response"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-lab"
                        >
                          {copiedMsgId === msg.id ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleShareMessage(msg)}
                          title="Share response"
                          aria-label="Share response"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-lab"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReplyMessage(msg)}
                          title="Reply to response"
                          aria-label="Reply to response"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-lab"
                        >
                          <Reply className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={streaming}
                          onClick={() => void handleRegenerateAssistant(msgIndex)}
                          title="Regenerate response"
                          aria-label="Regenerate response"
                          className="flex h-7 w-7 items-center justify-center rounded-md transition-colors hover-lab hover:text-lab disabled:opacity-40"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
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
                        <div className="h-3 w-3/5 rounded bg-lab-muted" />
                        <div className="h-3 w-2/5 rounded bg-lab-muted" />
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
          <div className="px-3 pb-2 sm:px-8">
            <div className="mx-auto flex w-full max-w-3xl justify-start">
              <div className="flex w-full max-w-md flex-col items-start gap-1">
                {homeContext.suggestions.slice(0, 4).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendPrompt(prompt)}
                    className="group flex max-w-full items-center gap-2 rounded-lg border border-lab bg-lab-surface/85 px-2.5 py-1.5 text-left text-xs text-lab-muted transition-colors hover-lab hover:text-lab"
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
        <div className="shrink-0 border-t border-lab bg-lab-shell px-3 py-3 pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:px-8">
          <div className="mx-auto w-full max-w-3xl">
            {actionNotice && (
              <div
                role="status"
                className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-accent/30 bg-lab-surface px-3 py-1.5 text-xs text-lab"
              >
                <span className="truncate">{actionNotice.text}</span>
                <div className="flex shrink-0 items-center gap-2">
                  {actionNotice.openDocs && (
                    <button
                      type="button"
                      onClick={() => {
                        setActionNotice(null);
                        onOpenWorkspace('documents');
                      }}
                      className="font-semibold text-accent hover:underline"
                    >
                      Open Documents
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setActionNotice(null)}
                    aria-label="Dismiss notice"
                    className="text-lab-subtle hover:text-lab"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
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
            {replyTo && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-lab-strong bg-lab-surface px-3 py-1.5 text-xs">
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-accent">
                    Replying to {replyTo.role === 'user' ? 'your message' : assistantName}:
                  </span>{' '}
                  <span className="truncate text-lab-muted">{replyTo.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyTo(null)}
                  aria-label="Cancel reply"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-lab-subtle hover:text-lab"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <div ref={modelPickerRef} className="relative">
              {modelPickerOpen && (
                <div
                  role="dialog"
                  aria-label="Select AI model"
                  className="absolute bottom-full right-0 z-40 mb-2 w-80 max-w-[calc(100vw-1.5rem)] rounded-xl border border-lab-strong bg-lab-surface shadow-2xl overflow-hidden"
                >
                  <div className="flex items-center justify-between border-b border-lab px-3.5 py-2.5">
                    <span className="text-xs font-semibold text-lab">Switch Active Model</span>
                    <button
                      type="button"
                      onClick={() => setModelPickerOpen(false)}
                      aria-label="Close model picker"
                      className="flex h-6 w-6 items-center justify-center rounded text-lab-subtle hover-lab hover:text-lab"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto p-1.5 space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectModel('auto');
                        setModelPickerOpen(false);
                      }}
                      className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        selectedModelId === 'auto'
                          ? 'bg-lab-muted border border-lab text-lab'
                          : 'text-lab-muted hover-lab hover:text-lab'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-lab">Auto (Best Free Route)</p>
                        <p className="text-[11px] text-lab-subtle">Automatically picks the best healthy free model.</p>
                      </div>
                      {selectedModelId === 'auto' && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />}
                    </button>

                    {chatModels.map((m) => {
                      const active = m.id === selectedModelId;
                      const resetInfo = m.health === 'limit_reached' ? formatResetRemaining(m.limitExhaustedUntil) : null;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            onSelectModel(m.id);
                            setModelPickerOpen(false);
                          }}
                          className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            active
                              ? 'bg-lab-muted border border-lab text-lab'
                              : 'text-lab-muted hover-lab hover:text-lab'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-lab">{m.label}</span>
                              <span className="text-[10px] font-mono text-lab-subtle">{m.provider.replace('Google ', '')}</span>
                              {m.health === 'limit_reached' && (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                  Limit{resetInfo ? ` · ${resetInfo.shortLabel}` : ''}
                                </span>
                              )}
                            </div>
                            <p
                              className={`text-[11px] leading-snug ${
                                m.health === 'limit_reached'
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'truncate text-lab-subtle'
                              }`}
                            >
                              {m.health === 'limit_reached'
                                ? resetInfo?.fullLabel || m.cooldownReason || 'Rate limit reached — will failover automatically'
                                : m.note}
                            </p>
                          </div>
                          {active && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />}
                        </button>
                      );
                    })}
                  </div>
                  <div className="border-t border-lab bg-lab-muted/60 px-3 py-2 flex items-center justify-between">
                    <span className="text-[11px] text-lab-subtle">Paid routes locked off</span>
                    <button
                      type="button"
                      onClick={() => {
                        setModelPickerOpen(false);
                        onOpenWorkspace('registry');
                      }}
                      className="text-[11px] font-semibold text-accent hover:underline"
                    >
                      All models &amp; keys
                    </button>
                  </div>
                </div>
              )}

              {voiceLearnedNote && input.trim().length > 0 && (
                <div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-[11px] text-lab-subtle">
                  <span className="truncate">{voiceLearnedNote}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    {lastVoiceRaw && lastVoiceRaw.trim() !== input.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          const rawSnap = lastVoiceRaw;
                          const fixedSnap = input.trim();
                          void apiFetch<{ learnedPairs: Array<{ fromPhrase: string; toPhrase: string }> }>(
                            '/api/speech-profile/corrections',
                            {
                              method: 'POST',
                              body: JSON.stringify({ rawText: rawSnap, correctedText: fixedSnap, context: 'chat' }),
                            }
                          )
                            .then((res) => {
                              setLastVoiceRaw(fixedSnap);
                              setVoiceLearnedNote(
                                res.learnedPairs.length > 0
                                  ? `Learned ${res.learnedPairs.length} correction(s) for your speech.`
                                  : 'Saved.'
                              );
                            })
                            .catch(() => {});
                        }}
                        className="font-semibold text-accent hover:underline"
                      >
                        Save fix now
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setLastVoiceRaw(null);
                        setVoiceLearnedNote('');
                      }}
                      className="text-lab-subtle hover:text-lab"
                      aria-label="Dismiss speech note"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} className="flex items-end gap-2">
                <div className="flex flex-1 items-end rounded-xl border border-lab-strong bg-lab-surface px-3 py-2 focus-within-accent">
                  <textarea
                    ref={textareaRef}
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
                    className="max-h-40 min-h-[28px] w-full resize-none bg-transparent text-sm leading-relaxed text-lab placeholder:text-lab-subtle outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setModelPickerOpen((v) => !v)}
                    aria-label={
                      activeModelObj?.health === 'limit_reached'
                        ? `Switch model (${activeModelLabel} limit reached — ${activeResetInfo?.fullLabel || 'auto-switches'})`
                        : `Switch model (current: ${activeModelLabel})`
                    }
                    title={
                      activeModelObj?.health === 'limit_reached'
                        ? `${activeModelLabel} limit reached — ${activeResetInfo?.fullLabel || 'auto-switches'}`
                        : limitedChatModels.length > 0
                        ? `${activeModelLabel} (${limitedChatModels.length} model(s) in cooldown — tap to inspect reset times)`
                        : `Switch model (${activeModelLabel})`
                    }
                    aria-expanded={modelPickerOpen}
                    className={`relative ml-1 flex h-9 shrink-0 items-center justify-center gap-1 rounded-lg px-2 transition-colors ${
                      modelPickerOpen
                        ? 'bg-accent'
                        : activeModelObj?.health === 'limit_reached'
                        ? 'border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'text-lab-subtle hover-lab hover:text-lab'
                    }`}
                  >
                    <Cpu className="h-4 w-4" />
                    {activeModelObj?.health === 'limit_reached' ? (
                      <span className="font-mono text-[10px] font-semibold">
                        {activeResetInfo?.shortLabel || 'Limit'}
                      </span>
                    ) : (
                      limitedChatModels.length > 0 && (
                        <span
                          aria-hidden="true"
                          className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-amber-500"
                        />
                      )
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={transcribingNote}
                    onClick={() => void toggleVoiceNoteTranscribe()}
                    aria-label={recordingNote ? 'Stop recording and transcribe' : 'Record voice message to transcribe'}
                    title={recordingNote ? 'Stop & transcribe' : 'Record & transcribe voice note'}
                    className={`ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-40 ${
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
                    className="ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-lab-subtle transition-colors hover-lab hover:text-lab"
                  >
                    <Phone className="h-4 w-4" />
                  </button>
                </div>

              {streaming ? (
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Stop generating"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-lab-strong bg-lab-surface text-lab transition-colors hover-lab"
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
                      className={`h-7 sm:h-6 rounded-md px-2.5 sm:px-2 text-[11px] font-medium capitalize transition-colors ${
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
                      className={`h-7 sm:h-6 rounded-md px-2.5 sm:px-2 text-[11px] font-medium capitalize transition-colors ${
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
                      className={`inline-flex h-7 sm:h-6 items-center gap-0.5 rounded-md px-2.5 sm:px-2 text-[11px] font-medium capitalize transition-colors ${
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
                <button
                  type="button"
                  onClick={() => setModelPickerOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] text-lab-muted hover-lab hover:text-lab transition-colors"
                  title="Click to switch active model"
                >
                  <span className="max-w-[140px] truncate">{activeModelLabel}</span>
                  <ChevronUp className="h-3 w-3 shrink-0" />
                </button>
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
    </div>
  );
}
