import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Download,
  ExternalLink,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Pause,
  Play,
  Send,
  WifiOff,
  X,
} from 'lucide-react';
import type { DocumentItem, DurableTask, LinkedArtifactCard, WorkspaceId } from '../types.ts';
import { apiFetch, statusLabel } from '../lib/api.ts';

interface AssistantOverlayProps {
  open: boolean;
  onClose: () => void;
  assistantName: string;
  offline: boolean;
  documents: DocumentItem[];
  onSubmitPrompt: (text: string) => void;
  onExpandToChat: () => void;
  onOpenWorkspace: (ws: WorkspaceId) => void;
  onRefreshData: () => void;
  activeTask: DurableTask | null;
  onPauseTask: (taskId: string) => void;
  onResumeTask: (taskId: string) => void;
  onInspectTask: (taskId: string) => void;
}

interface OverlayResult {
  summaryText: string;
  modelUsed: string;
  linkedArtifacts: LinkedArtifactCard[];
}

export function AssistantOverlay({
  open,
  onClose,
  assistantName,
  offline,
  documents,
  onSubmitPrompt,
  onExpandToChat,
  onOpenWorkspace,
  onRefreshData,
  activeTask,
  onPauseTask,
  onResumeTask,
  onInspectTask,
}: AssistantOverlayProps) {
  const [text, setText] = useState('');
  const [lastVoiceRaw, setLastVoiceRaw] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [result, setResult] = useState<OverlayResult | null>(null);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const recRef = useRef<{ stop: () => void } | null>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 60);
    } else {
      stopListening();
    }
    return () => stopListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function stopListening() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    try {
      recRef.current?.stop();
    } catch {
      // ignore
    }
    recRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    try {
      void audioCtxRef.current?.close();
    } catch {
      // ignore
    }
    audioCtxRef.current = null;
    setListening(false);
    setLevel(0);
  }

  async function toggleMic() {
    if (listening) {
      stopListening();
      return;
    }
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        const avg = data.reduce((a, b) => a + b, 0) / data.length;
        setLevel(Math.min(1, avg / 90));
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
      setListening(true);

      const SpeechRec =
        (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
          .SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
      if (SpeechRec) {
        const rec = new SpeechRec() as {
          continuous: boolean;
          interimResults: boolean;
          lang: string;
          onresult: (e: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
          onend: () => void;
          start: () => void;
          stop: () => void;
        };
        rec.continuous = false;
        rec.interimResults = true;
        rec.lang = 'en-US';
        rec.onresult = (event) => {
          const last = event.results[event.results.length - 1]?.[0]?.transcript || '';
          if (last) {
            setText(last);
            setLastVoiceRaw(last);
          }
        };
        rec.onend = () => {
          stopListening();
          setText((current) => {
            if (current.trim() && !offline) {
              void apiFetch<{ text: string }>('/api/speech-profile/apply', {
                method: 'POST',
                body: JSON.stringify({ text: current, trackTranscription: true }),
              })
                .then((res) => {
                  if (res.text) {
                    setText(res.text);
                    setLastVoiceRaw(res.text);
                  }
                })
                .catch(() => {});
            }
            return current;
          });
        };
        rec.start();
        recRef.current = rec;
      }
    } catch {
      setError('Microphone permission denied. You can still type your request below.');
      stopListening();
    }
  }

  async function handleRun(e?: React.FormEvent) {
    e?.preventDefault();
    const cleaned = text.trim();
    if (!cleaned || busy) return;
    if (lastVoiceRaw && lastVoiceRaw.trim() !== cleaned && !offline) {
      const rawSnap = lastVoiceRaw;
      void apiFetch('/api/speech-profile/corrections', {
        method: 'POST',
        body: JSON.stringify({ rawText: rawSnap, correctedText: cleaned, context: 'overlay' }),
      }).catch(() => {});
    }
    setLastVoiceRaw(null);
    stopListening();
    setError('');
    setBusy(true);

    if (offline) {
      const q = cleaned.toLowerCase();
      const hits = documents.filter(
        (d) => d.title.toLowerCase().includes(q) || d.contentText.toLowerCase().includes(q)
      );
      setResult({
        modelUsed: 'offline-cache',
        summaryText: hits.length
          ? `Offline search found ${hits.length} cached document(s) matching "${cleaned}".`
          : `You are offline. Cached search checked ${documents.length} saved document(s) and found no match for "${cleaned}".`,
        linkedArtifacts: hits.slice(0, 4).map((d) => ({
          workspace: 'documents',
          id: d.id,
          kind: 'document',
          title: d.title,
          subtitle: 'Available offline',
        })),
      });
      setBusy(false);
      return;
    }

    try {
      const res = await apiFetch<{
        summaryText: string;
        modelUsed: string;
        linkedArtifacts: LinkedArtifactCard[];
      }>('/api/overlay/command', {
        method: 'POST',
        body: JSON.stringify({ text: cleaned }),
      });
      setResult({
        summaryText: res.summaryText,
        modelUsed: res.modelUsed,
        linkedArtifacts: res.linkedArtifacts || [],
      });
      setText('');
      onRefreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run command.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  const orbScale = listening ? 1 + level * 0.42 : busy ? 1.08 : 1;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-6 pointer-events-none"
      role="dialog"
      aria-label={`${assistantName} overlay`}
    >
      <div className="pointer-events-auto w-full max-w-xl max-h-[88dvh] overflow-y-auto rounded-3xl border border-lab-strong bg-lab-surface/95 p-4 sm:p-5 shadow-2xl backdrop-blur-xl space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={() => void toggleMic()}
              aria-label={listening ? 'Stop listening' : 'Speak to Rare'}
              className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full"
            >
              <span
                className={`absolute inset-0 rounded-full blur-md opacity-75 transition-transform duration-75 ${
                  listening || busy ? 'siri-orb-ring-fast' : 'siri-orb-ring'
                }`}
                style={{ background: 'var(--rare-orb-bg)', transform: `scale(${orbScale})` }}
              />
              <span
                className="relative flex h-10 w-10 items-center justify-center rounded-full text-white shadow-inner transition-transform duration-75"
                style={{ background: 'var(--rare-orb-bg)', transform: `scale(${0.95 + level * 0.16})` }}
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : listening ? (
                  <MicOff className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </span>
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="font-display text-sm font-bold text-lab">{assistantName}</p>
                {offline && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-500">
                    <WifiOff className="h-3 w-3" /> Offline
                  </span>
                )}
              </div>
              <p className="text-xs text-lab-subtle truncate">
                {listening
                  ? 'Listening…'
                  : busy
                    ? 'Working…'
                    : 'Type or speak'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                onExpandToChat();
                onClose();
              }}
              aria-label="Open full assistant workspace"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-lab-subtle hover-lab hover:text-lab"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close overlay"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-lab-subtle hover-lab hover:text-lab"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <form onSubmit={(e) => void handleRun(e)} className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Ask ${assistantName}…`}
            className="h-11 flex-1 rounded-xl border border-lab-strong bg-lab-canvas px-3.5 text-sm text-lab placeholder:text-lab-subtle focus:outline-none"
          />
          <button
            type="submit"
            disabled={!text.trim() || busy}
            className="bg-accent flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-opacity disabled:opacity-40"
            aria-label="Send overlay command"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>

        {error && <p className="text-xs text-red-500">{error}</p>}

        {/* Live response & cross-workspace artifact cards */}
        {result && (
          <div className="space-y-2.5 rounded-2xl border border-lab bg-lab-canvas p-3.5 max-h-56 overflow-y-auto">
            <p className="text-xs leading-relaxed text-lab whitespace-pre-wrap">{result.summaryText.replace(/\*\*/g, '')}</p>
            {result.linkedArtifacts.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {result.linkedArtifacts.map((art) => (
                  <div
                    key={`${art.workspace}-${art.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-lab bg-lab-surface px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-lab">{art.title}</p>
                      <p className="truncate text-[11px] text-lab-subtle">{art.subtitle}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {art.downloadUrl && (
                        <a
                          href={art.downloadUrl}
                          className="bg-accent inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-semibold"
                        >
                          <Download className="h-3 w-3" /> {art.downloadLabel || 'File'}
                        </a>
                      )}
                      {art.secondaryDownloadUrl && (
                        <a
                          href={art.secondaryDownloadUrl}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-lab-strong bg-lab-surface px-2 text-[11px] font-semibold text-lab"
                        >
                          <Download className="h-3 w-3" /> {art.secondaryDownloadLabel}
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onOpenWorkspace(art.workspace);
                          onClose();
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-lab px-2 text-[11px] font-medium text-lab hover-lab"
                      >
                        <ExternalLink className="h-3 w-3" /> Open
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between pt-1 text-[11px] text-lab-subtle">
              <span>{result.modelUsed}</span>
              <button
                type="button"
                onClick={() => {
                  onSubmitPrompt(result.summaryText.slice(0, 140));
                  onClose();
                }}
                className="inline-flex items-center gap-1 text-accent font-medium"
              >
                Continue in Chat <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}

        {/* Active Task quick control */}
        {activeTask && !result && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-lab bg-lab-canvas px-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-lab">{activeTask.objective}</p>
              <p className="text-[11px] text-lab-subtle">{statusLabel(activeTask.status)}</p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {activeTask.status === 'paused' ? (
                <button
                  type="button"
                  onClick={() => onResumeTask(activeTask.id)}
                  className="flex h-7 items-center gap-1 rounded-md border border-lab px-2 text-[11px] font-medium text-lab hover-lab"
                >
                  <Play className="h-3 w-3" /> Resume
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onPauseTask(activeTask.id)}
                  className="flex h-7 items-center gap-1 rounded-md border border-lab px-2 text-[11px] font-medium text-lab hover-lab"
                >
                  <Pause className="h-3 w-3" /> Pause
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onInspectTask(activeTask.id);
                  onClose();
                }}
                className="flex h-7 items-center rounded-md border border-lab px-2 text-[11px] font-medium text-lab hover-lab"
              >
                Inspect
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
