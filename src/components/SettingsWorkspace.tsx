import { useEffect, useRef, useState } from 'react';
import { Check, Download, LogOut, Mic, MicOff, Moon, Play, Plus, RotateCcw, Smartphone, Square, Sun, Trash2, Upload, X } from 'lucide-react';
import type { AccentColor, ModelCapabilityEntry, SpeechProfile, UserProfile, VoiceCloneProfile } from '../types.ts';
import { apiFetch, buildHeaders } from '../lib/api.ts';

const NATURAL_VOICES = [
  { id: 'Zephyr', label: 'Zephyr', tone: 'Warm & natural' },
  { id: 'Aoede', label: 'Aoede', tone: 'Expressive & bright' },
  { id: 'Puck', label: 'Puck', tone: 'Upbeat & lively' },
  { id: 'Kore', label: 'Kore', tone: 'Calm & balanced' },
  { id: 'Charon', label: 'Charon', tone: 'Deep & steady' },
  { id: 'Fenrir', label: 'Fenrir', tone: 'Clear & confident' },
] as const;

interface SettingsWorkspaceProps {
  user: UserProfile;
  models: ModelCapabilityEntry[];
  onUpdatePreferences: (patch: Partial<UserProfile['preferences']>) => Promise<void>;
  wakeEnabled: boolean;
  wakeSupported: boolean;
  onToggleWake: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

const ACCENT_OPTIONS: Array<{
  id: AccentColor;
  label: string;
  description: string;
  swatch: string;
  previewLight: string;
  previewDark: string;
}> = [
  {
    id: 'blue',
    label: 'Blue · AI Lab',
    description: 'Luminous sapphire with subtle violet depth',
    swatch: 'linear-gradient(135deg, #2563EB 0%, #4F46E5 60%, #7C3AED 100%)',
    previewLight: 'linear-gradient(135deg, #EBF2FF 0%, #D6E4FF 65%, #E9E2FF 100%)',
    previewDark: 'linear-gradient(135deg, #050B1D 0%, #0C1E4A 65%, #24164D 100%)',
  },
  {
    id: 'purple',
    label: 'Purple · Aurora',
    description: 'Spectrum blend of blue, violet, rose, and gold',
    swatch: 'linear-gradient(135deg, #3B82F6 0%, #7C3AED 45%, #E11D48 80%, #EAB308 100%)',
    previewLight: 'linear-gradient(135deg, #EAEFFF 0%, #EFE5FF 50%, #FCE8EF 100%)',
    previewDark: 'linear-gradient(135deg, #0B0A24 0%, #1F0F47 52%, #35102B 100%)',
  },
  {
    id: 'red',
    label: 'Red · Crimson',
    description: 'Full ruby-tinted canvas and deep burgundy chrome',
    swatch: 'linear-gradient(135deg, #DC2626 0%, #BE123C 100%)',
    previewLight: 'linear-gradient(135deg, #FDEEEF 0%, #F9D2D7 100%)',
    previewDark: 'linear-gradient(135deg, #160508 0%, #3E0F19 100%)',
  },
  {
    id: 'yellow',
    label: 'Yellow · Solar',
    description: 'Warm amber ivory or dark obsidian gold',
    swatch: 'linear-gradient(135deg, #FACC15 0%, #F59E0B 100%)',
    previewLight: 'linear-gradient(135deg, #FDF7E4 0%, #F6E2A5 100%)',
    previewDark: 'linear-gradient(135deg, #140F03 0%, #3A2A08 100%)',
  },
  {
    id: 'green',
    label: 'Green · Bio-Tech',
    description: 'Emerald glass surfaces with teal highlights',
    swatch: 'linear-gradient(135deg, #16A34A 0%, #0D9488 100%)',
    previewLight: 'linear-gradient(135deg, #E9F8F0 0%, #C6ECD9 100%)',
    previewDark: 'linear-gradient(135deg, #04130D 0%, #0E3B28 100%)',
  },
];

export function SettingsWorkspace({
  user,
  models,
  onUpdatePreferences,
  wakeEnabled,
  wakeSupported,
  onToggleWake,
  onOpenAuth,
  onLogout,
}: SettingsWorkspaceProps) {
  const { preferences } = user;
  const freeModels = models.filter((m) => m.enabledByPolicy && m.costTier === 'free' && m.modality === 'chat');
  const isDark = preferences.theme === 'dark';

  const [voices, setVoices] = useState<VoiceCloneProfile[]>([]);
  const [elevenLabsReady, setElevenLabsReady] = useState(false);
  const [cloneName, setCloneName] = useState('');
  const [cloneBusy, setCloneBusy] = useState(false);
  const [cloneError, setCloneError] = useState('');
  const [recordingSample, setRecordingSample] = useState(false);
  const [sampleBlob, setSampleBlob] = useState<{ blob: Blob; name: string } | null>(null);
  const [testPhrase, setTestPhrase] = useState('Hello! This is my cloned voice inside Rare.');
  const sampleFileRef = useRef<HTMLInputElement | null>(null);
  const sampleRecRef = useRef<MediaRecorder | null>(null);
  const sampleChunksRef = useRef<Blob[]>([]);
  const sampleStreamRef = useRef<MediaStream | null>(null);

  const [speechProfile, setSpeechProfile] = useState<SpeechProfile | null>(null);
  const [accentOrStyle, setAccentOrStyle] = useState('');
  const [styleNotes, setStyleNotes] = useState('');
  const [vocabInput, setVocabInput] = useState('');
  const [ruleFrom, setRuleFrom] = useState('');
  const [ruleTo, setRuleTo] = useState('');
  const [sampleInput, setSampleInput] = useState('');
  const [sampleOutput, setSampleOutput] = useState<{ text: string; appliedCount: number } | null>(null);
  const [speechBusy, setSpeechBusy] = useState(false);
  const [speechMsg, setSpeechMsg] = useState('');
  const [speechError, setSpeechError] = useState('');
  const [confirmResetSpeech, setConfirmResetSpeech] = useState(false);

  useEffect(() => {
    void apiFetch<{ voices: VoiceCloneProfile[]; elevenLabsConfigured: boolean }>('/api/voices')
      .then((res) => {
        setVoices(res.voices || []);
        setElevenLabsReady(Boolean(res.elevenLabsConfigured));
      })
      .catch(() => {});
    void apiFetch<{ profile: SpeechProfile }>('/api/speech-profile')
      .then((res) => {
        setSpeechProfile(res.profile);
        setAccentOrStyle(res.profile.accentOrStyle || '');
        setStyleNotes(res.profile.styleNotes || '');
      })
      .catch(() => {});
    return () => {
      sampleRecRef.current?.stop();
      sampleStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function toggleRecordSample() {
    if (recordingSample) {
      sampleRecRef.current?.stop();
      setRecordingSample(false);
      return;
    }
    setCloneError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      sampleStreamRef.current = stream;
      sampleChunksRef.current = [];
      const rec = new MediaRecorder(stream);
      sampleRecRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) sampleChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        sampleStreamRef.current = null;
        const blob = new Blob(sampleChunksRef.current, { type: rec.mimeType || 'audio/webm' });
        if (blob.size > 1024) {
          setSampleBlob({ blob, name: `voice-sample-${Date.now()}.webm` });
        }
      };
      rec.start();
      setRecordingSample(true);
    } catch {
      setCloneError('Allow microphone permission or upload a voice sample file.');
    }
  }

  async function handleCloneVoice(e: React.FormEvent) {
    e.preventDefault();
    if (!cloneName.trim() || !sampleBlob || cloneBusy) return;
    setCloneBusy(true);
    setCloneError('');
    try {
      const fd = new FormData();
      fd.append('name', cloneName.trim());
      fd.append('sample', sampleBlob.blob, sampleBlob.name);
      const res = await apiFetch<{ voice: VoiceCloneProfile }>('/api/voices/clone', {
        method: 'POST',
        body: fd,
      });
      setVoices((prev) => [res.voice, ...prev]);
      setCloneName('');
      setSampleBlob(null);
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : 'Could not save voice sample.');
    } finally {
      setCloneBusy(false);
    }
  }

  async function handleDeleteVoice(id: string) {
    try {
      await apiFetch(`/api/voices/${id}`, { method: 'DELETE' });
      setVoices((prev) => prev.filter((v) => v.id !== id));
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : 'Could not delete voice.');
    }
  }

  async function handlePlayClone(voiceId: string) {
    setCloneError('');
    try {
      const res = await fetch('/api/voices/speak', {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders(),
        body: JSON.stringify({ voiceId, text: testPhrase }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Playback failed.' }));
        throw new Error(body.error || 'Playback failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : 'Playback failed.');
    }
  }

  async function handleSaveSpeechStyle(e: React.FormEvent) {
    e.preventDefault();
    if (speechBusy) return;
    setSpeechBusy(true);
    setSpeechError('');
    setSpeechMsg('');
    try {
      const res = await apiFetch<{ profile: SpeechProfile }>('/api/speech-profile', {
        method: 'PATCH',
        body: JSON.stringify({ accentOrStyle: accentOrStyle.trim(), styleNotes: styleNotes.trim() }),
      });
      setSpeechProfile(res.profile);
      setSpeechMsg('Speaking style saved.');
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : 'Could not save speaking style.');
    } finally {
      setSpeechBusy(false);
    }
  }

  async function handleAddVocab(e: React.FormEvent) {
    e.preventDefault();
    const term = vocabInput.trim();
    if (!term || speechBusy) return;
    setSpeechBusy(true);
    setSpeechError('');
    setSpeechMsg('');
    try {
      const res = await apiFetch<{ profile: SpeechProfile }>('/api/speech-profile/vocab', {
        method: 'POST',
        body: JSON.stringify({ term }),
      });
      setSpeechProfile(res.profile);
      setVocabInput('');
      setSpeechMsg(`Added "${term}" to vocabulary.`);
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : 'Could not add vocabulary term.');
    } finally {
      setSpeechBusy(false);
    }
  }

  async function handleRemoveVocab(termToRemove: string) {
    if (!speechProfile || speechBusy) return;
    setSpeechBusy(true);
    setSpeechError('');
    setSpeechMsg('');
    try {
      const nextVocab = speechProfile.customVocabulary.filter((t) => t !== termToRemove);
      const res = await apiFetch<{ profile: SpeechProfile }>('/api/speech-profile', {
        method: 'PATCH',
        body: JSON.stringify({ customVocabulary: nextVocab }),
      });
      setSpeechProfile(res.profile);
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : 'Could not remove vocabulary term.');
    } finally {
      setSpeechBusy(false);
    }
  }

  async function handleAddCorrectionRule(e: React.FormEvent) {
    e.preventDefault();
    const fromPhrase = ruleFrom.trim();
    const toPhrase = ruleTo.trim();
    if (!fromPhrase || !toPhrase || speechBusy) return;
    setSpeechBusy(true);
    setSpeechError('');
    setSpeechMsg('');
    try {
      const res = await apiFetch<{ profile: SpeechProfile }>('/api/speech-profile/corrections', {
        method: 'POST',
        body: JSON.stringify({ fromPhrase, toPhrase, context: 'manual' }),
      });
      setSpeechProfile(res.profile);
      setRuleFrom('');
      setRuleTo('');
      setSpeechMsg(`Saved rule: "${fromPhrase}" → "${toPhrase}".`);
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : 'Could not save correction rule.');
    } finally {
      setSpeechBusy(false);
    }
  }

  async function handleDeleteCorrectionRule(id: string) {
    if (speechBusy) return;
    setSpeechBusy(true);
    setSpeechError('');
    try {
      const res = await apiFetch<{ profile: SpeechProfile }>(`/api/speech-profile/corrections/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      setSpeechProfile(res.profile);
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : 'Could not delete rule.');
    } finally {
      setSpeechBusy(false);
    }
  }

  async function handleTestSpeechPhrase(e: React.FormEvent) {
    e.preventDefault();
    if (!sampleInput.trim() || speechBusy) return;
    setSpeechBusy(true);
    setSpeechError('');
    try {
      const res = await apiFetch<{ text: string; applied: Array<{ fromPhrase: string; toPhrase: string }> }>(
        '/api/speech-profile/apply',
        {
          method: 'POST',
          body: JSON.stringify({ text: sampleInput.trim(), trackTranscription: false }),
        }
      );
      setSampleOutput({ text: res.text, appliedCount: (res.applied || []).length });
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : 'Could not test phrase.');
    } finally {
      setSpeechBusy(false);
    }
  }

  async function handleResetSpeechProfile() {
    if (speechBusy) return;
    setSpeechBusy(true);
    setSpeechError('');
    setSpeechMsg('');
    try {
      const res = await apiFetch<{ profile: SpeechProfile }>('/api/speech-profile', {
        method: 'DELETE',
      });
      setSpeechProfile(res.profile);
      setAccentOrStyle('');
      setStyleNotes('');
      setSampleOutput(null);
      setConfirmResetSpeech(false);
      setSpeechMsg('Speech learning memory cleared.');
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : 'Could not reset speech memory.');
    } finally {
      setSpeechBusy(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto w-full max-w-3xl space-y-8">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
            Settings
          </h1>
          <p className="mt-1 text-sm text-lab-subtle">
            Transform the entire workspace theme, surface polarity, voice controls, tap markers, and default free model route.
          </p>
        </div>

        {/* Account */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="bg-accent flex h-10 w-10 items-center justify-center rounded-full text-xs font-semibold">
                {user.initials}
              </div>
              <div>
                <p className="text-sm font-semibold text-lab">
                  {user.displayName}
                </p>
                <p className="text-xs text-lab-subtle">
                  {user.isGuest ? 'Guest session — sign in to save across sessions' : user.email}
                </p>
              </div>
            </div>
            {user.isGuest ? (
              <button
                type="button"
                onClick={onOpenAuth}
                className="h-9 rounded-lg bg-accent px-4 text-xs font-semibold whitespace-nowrap"
              >
                Sign in or create account
              </button>
            ) : (
              <button
                type="button"
                onClick={onLogout}
                className="flex h-9 items-center gap-2 rounded-lg border border-lab-strong bg-lab-muted px-3.5 text-xs font-medium text-lab hover-lab"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign out</span>
              </button>
            )}
          </div>
        </section>

        {/* Execution, Permissions & Speed */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-lab">Execution, permissions &amp; speed</h2>
            <p className="mt-0.5 text-xs text-lab-subtle">
              Choose whether Rare plans before acting, asks permission, or runs fast autonomously.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-lab-muted">Work mode</p>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-lab bg-lab-muted p-1">
                {(['plan', 'work'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void onUpdatePreferences({ executionMode: m })}
                    className={`h-8 rounded-md text-xs font-medium capitalize transition-colors ${
                      (preferences.executionMode || 'work') === m ? 'bg-accent' : 'text-lab-muted hover:text-lab'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-lab-muted">Permissions</p>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-lab bg-lab-muted p-1">
                {(['ask', 'auto'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void onUpdatePreferences({ permissionMode: m })}
                    className={`h-8 rounded-md text-xs font-medium capitalize transition-colors ${
                      (preferences.permissionMode || 'auto') === m ? 'bg-accent' : 'text-lab-muted hover:text-lab'
                    }`}
                  >
                    {m === 'ask' ? 'Ask' : 'Auto'}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-lab-muted">Speed</p>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-lab bg-lab-muted p-1">
                {(['fast', 'balanced', 'deep'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void onUpdatePreferences({ speedMode: m })}
                    className={`h-8 rounded-md text-[11px] font-medium capitalize transition-colors ${
                      (preferences.speedMode || 'fast') === m ? 'bg-accent' : 'text-lab-muted hover:text-lab'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <p className="text-[11px] text-lab-subtle">
            Auto runs routine tasks without interruptions and still asks confirmation for sensitive or destructive actions.
          </p>
        </section>

        {/* Light / Dark Mode */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-lab">Surface polarity</h2>
            <p className="mt-0.5 text-xs text-lab-subtle">
              Switch between Light and Dark modes across the active color theme.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                { id: 'light', label: 'Light mode', icon: Sun },
                { id: 'dark', label: 'Dark mode', icon: Moon },
              ] as const
            ).map((option) => {
              const Icon = option.icon;
              const selected = preferences.theme === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => void onUpdatePreferences({ theme: option.id })}
                  className={`flex h-12 items-center justify-between rounded-xl border px-4 text-sm font-medium transition-colors ${
                    selected
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-lab bg-lab-muted text-lab-muted hover-lab'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4" />
                    <span>{option.label}</span>
                  </span>
                  {selected && <Check className="h-4 w-4" />}
                </button>
              );
            })}
          </div>
        </section>

        {/* Full-App Color Theme Picker */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-lab">
              App color theme
            </h2>
            <p className="mt-0.5 text-xs text-lab-subtle">
              Colors the entire workspace — canvas, sidebar, header, cards, borders, chat bubbles, and primary actions.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {ACCENT_OPTIONS.map((color) => {
              const selected = (preferences.accentColor || 'blue') === color.id;
              return (
                <button
                  key={color.id}
                  type="button"
                  onClick={() => void onUpdatePreferences({ accentColor: color.id })}
                  className={`flex flex-col items-start gap-2.5 rounded-xl border p-3.5 text-left transition-all ${
                    selected
                      ? 'border-accent bg-accent-soft'
                      : 'border-lab bg-lab-muted hover-lab'
                  }`}
                >
                  {/* Full-app mini surface preview */}
                  <div
                    className="relative flex h-12 w-full items-center justify-between overflow-hidden rounded-lg border border-black/10 px-3"
                    style={{ background: isDark ? color.previewDark : color.previewLight }}
                    aria-hidden="true"
                  >
                    <span
                      className="h-5 w-14 rounded-md shadow-xs"
                      style={{ background: color.swatch }}
                    />
                    <span
                      className="h-6 w-6 rounded-full border border-white/40 shadow-xs"
                      style={{ background: color.swatch }}
                    />
                  </div>
                  <div className="flex w-full items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-lab">
                        {color.label}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-snug text-lab-subtle">
                        {color.description}
                      </p>
                    </div>
                    {selected && <Check className="h-4 w-4 shrink-0 text-accent mt-0.5" />}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Assistant Voice */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-lab">Assistant voice</h2>
            <p className="mt-0.5 text-xs text-lab-subtle">
              Choose a natural voice for live calls.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {NATURAL_VOICES.map((voice) => {
              const active = (preferences.voiceName || 'Zephyr') === voice.id;
              return (
                <button
                  key={voice.id}
                  type="button"
                  onClick={() => void onUpdatePreferences({ voiceName: voice.id })}
                  className={`flex flex-col items-start rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                    active ? 'border-accent bg-accent-soft' : 'border-lab bg-lab-muted hover-lab'
                  }`}
                >
                  <span className="flex w-full items-center justify-between text-xs font-semibold text-lab">
                    <span>{voice.label}</span>
                    {active && <Check className="h-3.5 w-3.5 text-accent" />}
                  </span>
                  <span className="text-[11px] text-lab-subtle">{voice.tone}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Voice Cloning */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-lab">Voice cloning</h2>
            <p className="mt-0.5 text-xs text-lab-subtle">
              {elevenLabsReady
                ? 'ElevenLabs is connected. Record or upload a clean 30–60 second voice sample.'
                : 'Record or upload a voice sample now. Add ELEVENLABS_API_KEY in Secrets to enable live cloned speech.'}
            </p>
          </div>

          <form onSubmit={handleCloneVoice} className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={cloneName}
                onChange={(e) => setCloneName(e.target.value)}
                placeholder="Voice name (e.g., My Voice)"
                className="h-10 flex-1 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
              />
              <input
                ref={sampleFileRef}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.flac"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) setSampleBlob({ blob: f, name: f.name });
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => void toggleRecordSample()}
                className={`flex h-10 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold whitespace-nowrap ${
                  recordingSample ? 'bg-red-600 text-white' : 'border border-lab-strong bg-lab-muted text-lab hover-lab'
                }`}
              >
                {recordingSample ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                <span>{recordingSample ? 'Stop' : 'Record'}</span>
              </button>
              <button
                type="button"
                onClick={() => sampleFileRef.current?.click()}
                className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-semibold text-lab hover-lab whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Upload</span>
              </button>
              <button
                type="submit"
                disabled={cloneBusy || !cloneName.trim() || !sampleBlob}
                className="bg-accent h-10 rounded-lg px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                {cloneBusy ? 'Saving…' : 'Save voice'}
              </button>
            </div>
            {sampleBlob && (
              <p className="text-[11px] text-accent font-medium">
                Sample ready: {sampleBlob.name} ({Math.max(1, Math.round(sampleBlob.blob.size / 1024))} KB)
              </p>
            )}
            {cloneError && <p className="text-xs text-red-600 dark:text-red-400">{cloneError}</p>}
          </form>

          {voices.length > 0 && (
            <div className="space-y-2 border-t border-lab pt-3">
              {voices.some((v) => v.status === 'ready') && (
                <input
                  type="text"
                  value={testPhrase}
                  onChange={(e) => setTestPhrase(e.target.value)}
                  placeholder="Sample text to speak..."
                  className="h-9 w-full rounded-lg border border-lab bg-lab-muted px-3 text-xs text-lab"
                />
              )}
              {voices.map((v) => (
                <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-lab bg-lab-muted px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-lab">{v.name}</p>
                    <p className="text-[11px] text-lab-subtle">
                      {v.status === 'ready' ? 'Ready' : v.status === 'awaiting_api_key' ? 'Sample saved · awaiting ELEVENLABS_API_KEY' : v.note}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {v.status === 'ready' && (
                      <button
                        type="button"
                        onClick={() => void handlePlayClone(v.id)}
                        className="bg-accent flex h-8 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold"
                      >
                        <Play className="h-3 w-3" /> Play
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDeleteVoice(v.id)}
                      aria-label={`Delete voice ${v.name}`}
                      className="flex h-8 w-8 items-center justify-center rounded-md text-lab-subtle hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Adaptive Speech Learning */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-lab">Adaptive speech learning</h2>
              <p className="mt-0.5 text-xs text-lab-subtle">
                Rare learns your accent, phrasing, names, and corrections across Chat, Documents, Live Voice, and the Assistant Overlay.
              </p>
            </div>
            {confirmResetSpeech ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={speechBusy}
                  onClick={() => void handleResetSpeechProfile()}
                  className="h-8 rounded-md bg-red-600 px-2.5 text-[11px] font-semibold text-white disabled:opacity-50"
                >
                  Confirm reset
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetSpeech(false)}
                  className="h-8 rounded-md border border-lab-strong bg-lab-muted px-2.5 text-[11px] font-medium text-lab"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmResetSpeech(true)}
                className="flex h-8 items-center gap-1.5 rounded-md border border-lab bg-lab-muted px-2.5 text-[11px] font-medium text-lab-muted hover-lab"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset memory</span>
              </button>
            )}
          </div>

          {/* Stats */}
          <div className="grid grid-cols-3 gap-2.5 border-y border-lab py-3">
            <div>
              <p className="font-mono text-base font-semibold text-lab">
                {speechProfile?.stats.totalTranscriptions ?? 0}
              </p>
              <p className="text-[11px] text-lab-subtle">Transcriptions</p>
            </div>
            <div>
              <p className="font-mono text-base font-semibold text-lab">
                {speechProfile?.stats.totalCorrections ?? 0}
              </p>
              <p className="text-[11px] text-lab-subtle">Corrections learned</p>
            </div>
            <div>
              <p className="font-mono text-base font-semibold text-lab">
                {speechProfile?.stats.autoReplacementsApplied ?? 0}
              </p>
              <p className="text-[11px] text-lab-subtle">Auto-fixes applied</p>
            </div>
          </div>

          {/* Speaking Style */}
          <form onSubmit={handleSaveSpeechStyle} className="space-y-2.5">
            <p className="text-xs font-medium text-lab-muted">Accent &amp; speaking style</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={accentOrStyle}
                onChange={(e) => setAccentOrStyle(e.target.value)}
                placeholder="e.g., West African English, fast speaker"
                className="h-9 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
              />
              <input
                type="text"
                value={styleNotes}
                onChange={(e) => setStyleNotes(e.target.value)}
                placeholder="Notes (slang, cadence, preferred spelling)"
                className="h-9 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={speechBusy}
              className="bg-accent h-8 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50"
            >
              Save style
            </button>
          </form>

          {/* Custom Vocabulary */}
          <div className="space-y-2.5 border-t border-lab pt-4">
            <p className="text-xs font-medium text-lab-muted">Custom vocabulary &amp; names</p>
            <form onSubmit={handleAddVocab} className="flex gap-2">
              <input
                type="text"
                value={vocabInput}
                onChange={(e) => setVocabInput(e.target.value)}
                placeholder="Add brand, person, or technical term..."
                className="h-9 flex-1 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
              />
              <button
                type="submit"
                disabled={speechBusy || !vocabInput.trim()}
                className="flex h-9 items-center gap-1 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-semibold text-lab hover-lab disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </form>
            {(speechProfile?.customVocabulary.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {speechProfile!.customVocabulary.map((term) => (
                  <span
                    key={term}
                    className="inline-flex items-center gap-1 rounded-md border border-lab bg-lab-muted px-2 py-1 text-xs text-lab"
                  >
                    <span>{term}</span>
                    <button
                      type="button"
                      onClick={() => void handleRemoveVocab(term)}
                      aria-label={`Remove vocabulary term ${term}`}
                      className="text-lab-subtle hover:text-red-600"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Learned Corrections */}
          <div className="space-y-2.5 border-t border-lab pt-4">
            <p className="text-xs font-medium text-lab-muted">Correction rules</p>
            <form onSubmit={handleAddCorrectionRule} className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={ruleFrom}
                onChange={(e) => setRuleFrom(e.target.value)}
                placeholder="Heard as (e.g., rare lab)"
                className="h-9 flex-1 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
              />
              <input
                type="text"
                value={ruleTo}
                onChange={(e) => setRuleTo(e.target.value)}
                placeholder="Actually means (e.g., RareLab)"
                className="h-9 flex-1 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
              />
              <button
                type="submit"
                disabled={speechBusy || !ruleFrom.trim() || !ruleTo.trim()}
                className="bg-accent h-9 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                Add rule
              </button>
            </form>

            {(speechProfile?.corrections.length ?? 0) === 0 ? (
              <p className="text-[11px] text-lab-subtle">
                No corrections yet. Edit any voice transcript or add a rule above to teach Rare.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                {speechProfile!.corrections.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-lab bg-lab-muted px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs text-lab">
                        <span className="text-lab-subtle line-through">{c.fromPhrase}</span>
                        <span className="mx-1.5 text-lab-subtle">→</span>
                        <span className="font-semibold">{c.toPhrase}</span>
                      </p>
                      <p className="font-mono text-[10px] text-lab-subtle">
                        {c.context} · used {c.count}x
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteCorrectionRule(c.id)}
                      aria-label={`Delete rule ${c.fromPhrase} to ${c.toPhrase}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-lab-subtle hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Quick Preview */}
          <form onSubmit={handleTestSpeechPhrase} className="space-y-2 border-t border-lab pt-4">
            <p className="text-xs font-medium text-lab-muted">Test learned adaptation</p>
            <div className="flex gap-2">
              <input
                type="text"
                value={sampleInput}
                onChange={(e) => setSampleInput(e.target.value)}
                placeholder="Type a raw transcript to preview auto-correction..."
                className="h-9 flex-1 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs text-lab outline-none"
              />
              <button
                type="submit"
                disabled={speechBusy || !sampleInput.trim()}
                className="h-9 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-semibold text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
              >
                Preview
              </button>
            </div>
            {sampleOutput && (
              <p className="text-xs text-lab">
                Result: <span className="font-medium text-accent">{sampleOutput.text}</span>{' '}
                <span className="text-[11px] text-lab-subtle">
                  ({sampleOutput.appliedCount} {sampleOutput.appliedCount === 1 ? 'fix' : 'fixes'} applied)
                </span>
              </p>
            )}
          </form>

          {speechMsg && <p className="text-xs text-accent font-medium">{speechMsg}</p>}
          {speechError && <p className="text-xs text-red-600 dark:text-red-400">{speechError}</p>}
        </section>

        {/* Wake Phrase */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-lab">
                Wake phrase (&ldquo;Hey {preferences.assistantName || 'Rare'}&rdquo;)
              </h2>
              <p className="mt-0.5 text-xs text-lab-subtle">
                {wakeSupported
                  ? 'Active while this tab is open with microphone access.'
                  : 'Speech recognition is not supported in this browser.'}
              </p>
            </div>
            <button
              type="button"
              disabled={!wakeSupported}
              onClick={onToggleWake}
              className={`flex h-9 shrink-0 items-center gap-2 rounded-lg px-3.5 text-xs font-semibold transition-colors disabled:opacity-40 whitespace-nowrap ${
                wakeEnabled
                  ? 'bg-accent'
                  : 'border border-lab-strong bg-lab-muted text-lab hover-lab'
              }`}
            >
              {wakeEnabled ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
              <span>{wakeEnabled ? 'On' : 'Off'}</span>
            </button>
          </div>
        </section>

        {/* Standalone Android & Windows Desktop Apps */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-3">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
              <Smartphone className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-lab">Standalone phone &amp; laptop packages</h2>
              <p className="mt-0.5 text-xs text-lab-subtle">
                Download complete Android (.apk) and Windows (.exe) wrapper projects, each with an automated GitHub Actions build workflow.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href="/api/android-companion/download"
              className="bg-accent inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>RareAndroid.zip (APK)</span>
            </a>
            <a
              href="/api/desktop-companion/download"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-muted px-3.5 text-xs font-semibold text-lab hover-lab whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>RareDesktop-Windows.zip (.exe)</span>
            </a>
          </div>
        </section>

        {/* Tap Marker Feedback */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-lab">
                Visible tap feedback
              </h2>
              <p className="mt-0.5 text-xs text-lab-subtle">
                Show a touch ripple and coordinate marker when operating the Device Sandbox.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void onUpdatePreferences({ tapFeedbackEnabled: !preferences.tapFeedbackEnabled })}
              className={`h-9 rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                preferences.tapFeedbackEnabled
                  ? 'bg-accent'
                  : 'border border-lab-strong bg-lab-muted text-lab hover-lab'
              }`}
            >
              {preferences.tapFeedbackEnabled ? 'Enabled' : 'Disabled'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-lab pt-4 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-lab-subtle">Marker color</span>
              {(['#1D4ED8', '#0F766E', '#B45309', '#DC2626'] as const).map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => void onUpdatePreferences({ tapMarkerColor: hex })}
                  aria-label={`Set tap marker color ${hex}`}
                  className={`h-6 w-6 rounded-full border-2 ${
                    preferences.tapMarkerColor === hex
                      ? 'border-lab-strong scale-110'
                      : 'border-transparent'
                  }`}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
            <div className="flex items-center gap-1">
              <span className="mr-1 text-lab-subtle">Size</span>
              {(['sm', 'md', 'lg'] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => void onUpdatePreferences({ tapMarkerSize: size })}
                  className={`h-8 rounded-md px-2.5 font-mono uppercase ${
                    preferences.tapMarkerSize === size
                      ? 'bg-accent'
                      : 'border border-lab bg-lab-muted text-lab-muted hover-lab'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Default Free Model */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-lab">
              Default model route
            </h2>
            <p className="mt-0.5 text-xs text-lab-subtle">
              Only free-tier policy-compliant routes are selectable. If a model hits its limit, Rare automatically switches to the next healthy free model.
            </p>
          </div>
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => void onUpdatePreferences({ defaultModelId: 'auto' })}
              className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors ${
                preferences.defaultModelId === 'auto'
                  ? 'border-accent bg-accent-soft'
                  : 'border-lab bg-lab-muted hover-lab'
              }`}
            >
              <div>
                <p className="text-sm font-medium text-lab">Auto (Best Free Route)</p>
                <p className="font-mono text-[11px] text-lab-subtle">
                  auto · Automatically selects the best healthy free model per task
                </p>
              </div>
              {preferences.defaultModelId === 'auto' && <Check className="h-4 w-4 text-accent" />}
            </button>
            {freeModels.map((model) => {
              const selected = preferences.defaultModelId === model.id;
              return (
                <button
                  key={model.id}
                  type="button"
                  onClick={() => void onUpdatePreferences({ defaultModelId: model.id })}
                  className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors ${
                    selected
                      ? 'border-accent bg-accent-soft'
                      : 'border-lab bg-lab-muted hover-lab'
                  }`}
                >
                  <div>
                    <p className="text-sm font-medium text-lab">
                      {model.label}
                    </p>
                    <p className="font-mono text-[11px] text-lab-subtle">
                      {model.id} · {model.configured ? 'Ready' : `Needs ${model.envKeyHint || 'key'}`}
                    </p>
                  </div>
                  {selected && <Check className="h-4 w-4 text-accent" />}
                </button>
              );
            })}
          </div>
        </section>

        {/* Standalone App */}
        <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-2">
          <h2 className="text-sm font-semibold text-lab">Run Rare as a standalone app</h2>
          <p className="text-xs leading-relaxed text-lab-muted">
            Once published to its own URL, open Rare in Chrome, Edge, or Safari and select <span className="font-medium text-lab">Install app</span> or <span className="font-medium text-lab">Add to Home Screen</span> to launch it directly without opening an editor. To compile a native Android APK, download <span className="font-mono text-lab">RareAndroid.zip</span> above and open it in Android Studio.
          </p>
        </section>
      </div>
    </div>
  );
}
