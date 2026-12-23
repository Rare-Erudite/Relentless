import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Edit3, Mic, MicOff, PhoneOff, Volume2, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';

const VOICE_OPTIONS = [
  { id: 'Zephyr', label: 'Zephyr (Warm)' },
  { id: 'Aoede', label: 'Aoede (Expressive)' },
  { id: 'Puck', label: 'Puck (Upbeat)' },
  { id: 'Kore', label: 'Kore (Calm)' },
  { id: 'Charon', label: 'Charon (Deep)' },
  { id: 'Fenrir', label: 'Fenrir (Bold)' },
] as const;

interface VoiceCallModalProps {
  open: boolean;
  onClose: () => void;
  assistantName: string;
  preferredUserName: string;
  voiceName: string;
  onSelectVoice: (voice: 'Zephyr' | 'Aoede' | 'Puck' | 'Kore' | 'Charon' | 'Fenrir') => void;
}

interface TranscriptLine {
  id: string;
  speaker: 'you' | 'assistant';
  text: string;
}

type CallStatus = 'idle' | 'connecting' | 'connected' | 'error' | 'disconnected';

function float32ToInt16Base64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i += 1) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64PcmToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const outBuf = new ArrayBuffer(int16.length * 4);
  const float32 = new Float32Array(outBuf);
  for (let i = 0; i < int16.length; i += 1) {
    float32[i] = int16[i] / 0x8000;
  }
  return float32;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function VoiceCallModal({
  open,
  onClose,
  assistantName,
  preferredUserName,
  voiceName,
  onSelectVoice,
}: VoiceCallModalProps) {
  const [status, setStatus] = useState<CallStatus>('idle');
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [learnedNotice, setLearnedNotice] = useState('');

  const mutedRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const nextStartTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript]);

  const stopQueuedAudio = useCallback(() => {
    for (const node of activeSourcesRef.current) {
      try {
        node.stop();
      } catch {
        // ignore stopped nodes
      }
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    setSpeaking(false);
  }, []);

  const teardown = useCallback(() => {
    stopQueuedAudio();
    try {
      processorRef.current?.disconnect();
    } catch {
      // ignore
    }
    processorRef.current = null;
    try {
      sourceRef.current?.disconnect();
    } catch {
      // ignore
    }
    sourceRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (inputCtxRef.current) {
      void inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      void outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setLevel(0);
    setSpeaking(false);
  }, [stopQueuedAudio]);

  const appendTranscript = useCallback((speaker: 'you' | 'assistant', chunk: string) => {
    const clean = chunk.trim();
    if (!clean) return;
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.speaker === speaker && last.text.length < 400) {
        return [...prev.slice(0, -1), { ...last, text: `${last.text} ${clean}`.replace(/\s+/g, ' ') }];
      }
      return [...prev.slice(-40), { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, speaker, text: clean }];
    });
  }, []);

  useEffect(() => {
    if (!open) {
      teardown();
      setStatus('idle');
      setError('');
      setElapsedSec(0);
      setTranscript([]);
      setMuted(false);
      return;
    }

    let cancelled = false;
    setStatus('connecting');
    setError('');
    setElapsedSec(0);
    setTranscript([]);

    async function startCall() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Microphone capture is not available in this browser.');
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const inputCtx = new AudioCtx({ sampleRate: 16000 });
        const outputCtx = new AudioCtx({ sampleRate: 24000 });
        inputCtxRef.current = inputCtx;
        outputCtxRef.current = outputCtx;
        nextStartTimeRef.current = outputCtx.currentTime;

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}/api/live/voice?voice=${encodeURIComponent(voiceName || 'Zephyr')}`);
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (cancelled) return;
          try {
            const msg = JSON.parse(String(event.data)) as {
              type: string;
              status?: string;
              data?: string;
              text?: string;
              message?: string;
            };
            if (msg.type === 'status') {
              if (msg.status === 'connected') setStatus('connected');
              else if (msg.status === 'disconnected') setStatus('disconnected');
            } else if (msg.type === 'error') {
              setError(msg.message || 'Voice call error.');
              setStatus('error');
            } else if (msg.type === 'interrupted') {
              stopQueuedAudio();
            } else if (msg.type === 'input_transcript' && msg.text) {
              appendTranscript('you', msg.text);
            } else if (msg.type === 'output_transcript' && msg.text) {
              appendTranscript('assistant', msg.text);
            } else if (msg.type === 'audio' && msg.data && outputCtxRef.current) {
              const ctx = outputCtxRef.current;
              const samples = base64PcmToFloat32(msg.data);
              if (samples.length === 0) return;
              const buf = ctx.createBuffer(1, samples.length, 24000);
              buf.copyToChannel(samples, 0);
              const src = ctx.createBufferSource();
              src.buffer = buf;
              src.connect(ctx.destination);
              const startAt = Math.max(ctx.currentTime + 0.015, nextStartTimeRef.current);
              src.start(startAt);
              nextStartTimeRef.current = startAt + buf.duration;
              activeSourcesRef.current.push(src);
              setSpeaking(true);
              src.onended = () => {
                activeSourcesRef.current = activeSourcesRef.current.filter((n) => n !== src);
                if (activeSourcesRef.current.length === 0) {
                  setSpeaking(false);
                }
              };
            }
          } catch {
            // ignore bad frame
          }
        };

        ws.onerror = () => {
          if (!cancelled) {
            setError('Could not connect to the live voice server.');
            setStatus('error');
          }
        };

        ws.onclose = () => {
          if (!cancelled) {
            setStatus((prev) => (prev === 'error' ? 'error' : 'disconnected'));
          }
        };

        ws.onopen = () => {
          if (cancelled) return;
          void inputCtx.resume().catch(() => {});
          void outputCtx.resume().catch(() => {});
          const source = inputCtx.createMediaStreamSource(stream);
          const processor = inputCtx.createScriptProcessor(4096, 1, 1);
          sourceRef.current = source;
          processorRef.current = processor;

          processor.onaudioprocess = (e) => {
            if (cancelled || ws.readyState !== WebSocket.OPEN) return;
            const inputData = e.inputBuffer.getChannelData(0);
            let sumSq = 0;
            for (let i = 0; i < inputData.length; i += 1) {
              sumSq += inputData[i] * inputData[i];
            }
            const rms = Math.sqrt(sumSq / inputData.length);
            setLevel(mutedRef.current ? 0 : Math.min(1, rms * 6));

            if (!mutedRef.current) {
              const base64 = float32ToInt16Base64(inputData);
              ws.send(
                JSON.stringify({
                  type: 'audio',
                  data: base64,
                  mimeType: 'audio/pcm;rate=16000',
                })
              );
            }
          };

          source.connect(processor);
          processor.connect(inputCtx.destination);
        };
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to start voice call.');
          setStatus('error');
        }
      }
    }

    void startCall();

    return () => {
      cancelled = true;
      teardown();
    };
  }, [open, voiceName, teardown, stopQueuedAudio, appendTranscript]);

  useEffect(() => {
    if (status !== 'connected') return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [status]);

  if (!open) return null;

  const statusText =
    status === 'connecting'
      ? 'Connecting live audio...'
      : status === 'connected'
      ? formatDuration(elapsedSec)
      : status === 'error'
      ? 'Call unavailable'
      : 'Call ended';

  const ringScale = speaking ? 1.16 : 1 + level * 0.22;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={`Live voice call with ${assistantName}`}
    >
      <div className="flex w-full max-w-md max-h-[92dvh] flex-col overflow-y-auto rounded-2xl border border-lab bg-lab-shell shadow-2xl">
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2 border-b border-lab px-5 py-3.5">
          <div className="min-w-0">
            <p className="font-display text-sm font-bold text-lab truncate">
              {assistantName}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <select
              value={voiceName}
              onChange={(e) => onSelectVoice(e.target.value as 'Zephyr' | 'Aoede' | 'Puck' | 'Kore' | 'Charon' | 'Fenrir')}
              aria-label="Select voice"
              className="h-8 rounded-lg border border-lab bg-lab-surface px-2 text-[11px] font-medium text-lab outline-none"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>{v.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close voice call"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-lab-subtle transition-colors hover-lab hover:text-lab"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Center reactive orb */}
        <div className="flex flex-col items-center px-6 py-5 sm:py-8">
          <div className="relative flex h-28 w-28 items-center justify-center">
            <div
              className={`absolute inset-0 rounded-full transition-transform duration-150 ${
 status === 'connected' ? 'bg-accent-soft' : 'bg-lab-muted'
 }`}
              style={{ transform: `scale(${ringScale})` }}
              aria-hidden="true"
            />
            <div className="relative z-10 flex h-20 w-20 items-center justify-center rounded-full border border-lab-strong bg-lab-surface shadow-lg">
              {speaking ? (
                <Volume2 className="h-7 w-7 text-accent" />
              ) : muted ? (
                <MicOff className="h-7 w-7 text-neutral-400" />
              ) : (
                <Mic className={`h-7 w-7 ${status === 'connected' ? 'text-accent' : 'text-neutral-400'}`} />
              )}
            </div>
          </div>

          <h2 className="mt-5 font-display text-lg font-bold text-lab">
            {assistantName}
          </h2>
          <p className="mt-1 text-xs font-medium text-lab-subtle tabular-nums">
            {statusText}
          </p>
          {preferredUserName && status === 'connected' && (
            <p className="mt-1 text-[11px] text-lab-subtle">
              Calling you {preferredUserName}
            </p>
          )}
          {error && (
            <p className="mt-3 max-w-xs text-center text-xs text-red-700 dark:text-red-400" role="alert">
              {error}
            </p>
          )}
        </div>

        {/* Live transcript */}
        <div className="mx-5 max-h-40 min-h-[72px] overflow-y-auto rounded-xl border border-lab bg-lab-muted p-3 text-xs space-y-2">
          {transcript.length === 0 ? (
            <p className="text-lab-subtle">
              {status === 'connected'
                ? `Speak naturally. Live transcript appears here.`
                : 'Waiting for call audio...'}
            </p>
          ) : (
            transcript.map((line) => (
              <div key={line.id} className="group flex items-start justify-between gap-2">
                {editingId === line.id ? (
                  <div className="flex flex-1 items-center gap-1.5">
                    <input
                      type="text"
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      className="h-7 flex-1 rounded border border-accent bg-lab-surface px-2 text-xs text-lab outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const cleaned = editValue.trim();
                        if (cleaned && cleaned !== line.text) {
                          void apiFetch<{ learnedPairs: Array<{ fromPhrase: string; toPhrase: string }> }>(
                            '/api/speech-profile/corrections',
                            {
                              method: 'POST',
                              body: JSON.stringify({
                                rawText: line.text,
                                correctedText: cleaned,
                                context: 'live_voice',
                              }),
                            }
                          )
                            .then((res) => {
                              setTranscript((prev) =>
                                prev.map((l) => (l.id === line.id ? { ...l, text: cleaned } : l))
                              );
                              setLearnedNotice(
                                res.learnedPairs.length > 0
                                  ? `Learned ${res.learnedPairs.length} speech correction(s).`
                                  : 'Updated.'
                              );
                              window.setTimeout(() => setLearnedNotice(''), 3000);
                            })
                            .catch(() => {});
                        }
                        setEditingId(null);
                      }}
                      className="bg-accent flex h-7 w-7 shrink-0 items-center justify-center rounded"
                      aria-label="Save speech correction"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-lab text-lab-subtle hover:text-lab"
                      aria-label="Cancel correction"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="min-w-0 flex-1">
                      <span className="font-semibold text-lab">
                        {line.speaker === 'you' ? preferredUserName || 'You' : assistantName}:
                      </span>{' '}
                      <span className="text-lab-muted">{line.text}</span>
                    </div>
                    {line.speaker === 'you' && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(line.id);
                          setEditValue(line.text);
                        }}
                        aria-label="Correct how Rare heard this"
                        title="Teach Rare a correction"
                        className="shrink-0 opacity-60 hover:opacity-100 text-lab-subtle hover:text-accent"
                      >
                        <Edit3 className="h-3 w-3" />
                      </button>
                    )}
                  </>
                )}
              </div>
            ))
          )}
          {learnedNotice && (
            <p className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">{learnedNotice}</p>
          )}
          <div ref={transcriptEndRef} />
        </div>

        {/* Call controls */}
        <div className="mt-5 flex items-center justify-center gap-4 border-t border-lab px-6 py-5">
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            disabled={status !== 'connected'}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            className={`flex h-12 w-12 items-center justify-center rounded-full border transition-colors disabled:opacity-40 ${
 muted
 ? 'border-neutral-900 bg-neutral-900 text-white dark:border-lab dark:bg-neutral-100 dark:text-neutral-900'
 : 'border-lab-strong bg-lab-surface text-lab hover-lab'
 }`}
          >
            {muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="End voice call"
            className="flex h-12 items-center gap-2 rounded-full bg-red-600 px-6 text-sm font-semibold text-white transition-colors hover:bg-red-700"
          >
            <PhoneOff className="h-4 w-4" />
            <span>End call</span>
          </button>
        </div>
      </div>
    </div>
  );
}
