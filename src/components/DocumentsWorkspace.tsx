import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AudioLines, Check, Download, Edit3, FilePlus, Link2, Mic, Search, Square, Trash2, Upload } from 'lucide-react';
import type { DocumentItem } from '../types.ts';
import { apiFetch, formatBytes, formatRelativeTime, safeExternalUrl } from '../lib/api.ts';

interface DocumentsWorkspaceProps {
  documents: DocumentItem[];
  onDocumentsChange: (docs: DocumentItem[]) => void;
}

export function DocumentsWorkspace({ documents, onDocumentsChange }: DocumentsWorkspaceProps) {
  const [selectedId, setSelectedId] = useState<string | null>(documents[0]?.id ?? null);
  const [search, setSearch] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [showCreator, setShowCreator] = useState(false);
  const [busy, setBusy] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [transcriptTitle, setTranscriptTitle] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [editingTranscript, setEditingTranscript] = useState(false);
  const [draftTranscript, setDraftTranscript] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const audioFileRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (!recording) {
      setRecordingSec(0);
      return;
    }
    const id = window.setInterval(() => setRecordingSec((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => {
    return () => {
      recorderRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const filtered = documents.filter(
    (d) =>
      d.title.toLowerCase().includes(search.toLowerCase()) ||
      d.contentText.toLowerCase().includes(search.toLowerCase())
  );
  const selected = documents.find((d) => d.id === selectedId) || filtered[0] || null;

  function upsertDoc(doc: DocumentItem) {
    const exists = documents.some((d) => d.id === doc.id);
    onDocumentsChange(exists ? documents.map((d) => (d.id === doc.id ? doc : d)) : [doc, ...documents]);
    setSelectedId(doc.id);
  }

  async function handleFileUpload(file: File | undefined) {
    if (!file) return;
    setBusy('upload');
    setError('');
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await apiFetch<{ document: DocumentItem }>('/api/documents/upload', {
        method: 'POST',
        body: formData,
      });
      upsertDoc(res.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy('');
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function uploadAudioForTranscript(blob: Blob, filename: string) {
    setBusy('transcribe');
    setError('');
    try {
      const formData = new FormData();
      formData.append('audio', blob, filename);
      if (transcriptTitle.trim()) {
        formData.append('title', transcriptTitle.trim());
      }
      const res = await apiFetch<{
        document: DocumentItem;
        appliedCorrections?: Array<{ fromPhrase: string; toPhrase: string }>;
      }>('/api/documents/transcribe', {
        method: 'POST',
        body: formData,
      });
      setTranscriptTitle('');
      if (res.appliedCorrections && res.appliedCorrections.length > 0) {
        setNotice(`Transcribed with ${res.appliedCorrections.length} learned speech fix(es) applied.`);
      }
      upsertDoc(res.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audio transcription failed.');
    } finally {
      setBusy('');
      if (audioFileRef.current) audioFileRef.current.value = '';
    }
  }

  async function handleStartRecording() {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onerror = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setRecording(false);
        setError('Voice recording failed on this browser. Try uploading an audio file instead.');
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const type = recorder.mimeType || mimeType || 'audio/webm';
        const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
        const blob = new Blob(chunksRef.current, { type });
        if (blob.size < 256) {
          setError('Recording was too short or empty. Please record for at least 1 second and try again.');
          return;
        }
        void uploadAudioForTranscript(blob, `voice-note-${Date.now()}.${ext}`);
      };

      recorder.start(250);
      setRecording(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Microphone access is required to record audio.');
    }
  }

  function handleStopRecording() {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setRecording(false);
  }

  async function handleImportUrl(e: FormEvent) {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setBusy('url');
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ document: DocumentItem; strategy?: string; notice?: string }>('/api/links/read', {
        method: 'POST',
        body: JSON.stringify({ url: urlInput.trim() }),
      });
      setUrlInput('');
      if (res.notice) setNotice(res.notice);
      upsertDoc(res.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'URL read failed.');
    } finally {
      setBusy('');
    }
  }

  async function handleTranscribeUrl() {
    if (!urlInput.trim()) return;
    setBusy('transcribe-url');
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{
        document: DocumentItem;
        appliedCorrections?: Array<{ fromPhrase: string; toPhrase: string }>;
      }>('/api/documents/transcribe-url', {
        method: 'POST',
        body: JSON.stringify({ url: urlInput.trim(), title: transcriptTitle.trim() || undefined }),
      });
      setUrlInput('');
      setTranscriptTitle('');
      upsertDoc(res.document);
      if (res.appliedCorrections && res.appliedCorrections.length > 0) {
        setNotice(`Transcribed link with ${res.appliedCorrections.length} learned speech fix(es) applied.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not transcribe that link.');
    } finally {
      setBusy('');
    }
  }

  async function handleDownloadMediaUrl() {
    if (!urlInput.trim()) return;
    setBusy('media-download');
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/media/download', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'RARE-Specials',
        },
        body: JSON.stringify({ url: urlInput.trim() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Media download failed.' }));
        throw new Error(body.error || 'Media download failed.');
      }
      const blob = await res.blob();
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      const disp = res.headers.get('content-disposition') || '';
      const nameMatch = disp.match(/filename="?([^"]+)"?/i);
      a.download = nameMatch?.[1] || 'rare-media';
      a.click();
      URL.revokeObjectURL(dlUrl);
      setNotice('Direct public media file downloaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Direct media download failed.');
    } finally {
      setBusy('');
    }
  }

  async function handleCreateDoc(e: FormEvent) {
    e.preventDefault();
    if (!newTitle.trim() || !newBody.trim()) return;
    setBusy('create');
    setError('');
    try {
      const res = await apiFetch<{ document: DocumentItem }>('/api/documents', {
        method: 'POST',
        body: JSON.stringify({ title: newTitle.trim(), contentText: newBody }),
      });
      setNewTitle('');
      setNewBody('');
      setShowCreator(false);
      upsertDoc(res.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create document.');
    } finally {
      setBusy('');
    }
  }

  async function handleAnalyze(docId: string, mode: 'summarize' | 'extract') {
    setBusy(mode);
    setError('');
    try {
      const res = await apiFetch<{ document: DocumentItem }>(`/api/documents/${docId}/analyze`, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      upsertDoc(res.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed.');
    } finally {
      setBusy('');
    }
  }

  async function handleDelete(docId: string) {
    try {
      await apiFetch(`/api/documents/${docId}`, { method: 'DELETE' });
      const next = documents.filter((d) => d.id !== docId);
      onDocumentsChange(next);
      if (selectedId === docId) setSelectedId(next[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete document.');
    }
  }

  const mm = String(Math.floor(recordingSec / 60)).padStart(2, '0');
  const ss = String(recordingSec % 60).padStart(2, '0');

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 pb-8 sm:px-8">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
              Documents, Transcripts &amp; PDF
            </h1>
            <p className="mt-1 text-sm text-lab-subtle">
              Upload files, transcribe voice recordings or audio files, retrieve links safely, and export real PDFs.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.html,.htm,.pdf,.docx,.doc,.xlsx,.xls,.pptx,.ppt,.rtf,.odt,.ods,.odp,.epub,.log,.ini,.sql,.sh,.py,.js,.ts,.tsx,.jsx,.java,.kt,.swift,.c,.cpp,.cs,.go,.rs,.php,.rb,.dart,.lua,.r,.css,.svg,.png,.jpg,.jpeg,.webp,.gif,.bmp,text/*,image/*"
              onChange={(e) => void handleFileUpload(e.target.files?.[0])}
              className="hidden"
            />
            <input
              ref={audioFileRef}
              type="file"
              accept=".mp3,.wav,.m4a,.webm,.ogg,.flac,.aac,.opus,.wma,.amr,.3gp,.mp4,.mov,.mkv,.avi,.wmv,.mpeg,.mpg,.m4v,.ogv,audio/*,video/*"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void uploadAudioForTranscript(f, f.name);
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy === 'upload'}
              className="flex h-10 items-center gap-2 rounded-lg border border-lab-strong bg-lab-surface px-4 text-xs font-medium text-lab hover-lab whitespace-nowrap"
            >
              <Upload className="h-4 w-4" />
              <span>{busy === 'upload' ? 'Uploading...' : 'Upload file'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreator((v) => !v)}
              className="flex h-10 items-center gap-2 rounded-lg bg-accent px-4 text-xs font-semibold whitespace-nowrap"
            >
              <FilePlus className="h-4 w-4" />
              <span>New document</span>
            </button>
          </div>
        </div>

        {/* Dedicated Audio Transcription Bar */}
        <section className="rounded-xl border border-lab bg-lab-surface p-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                <AudioLines className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-lab">
                  Audio transcription
                </h2>
                <p className="text-xs text-lab-subtle">
                  Record a voice memo or upload any audio or video file up to <strong>200 MB</strong>.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={transcriptTitle}
                onChange={(e) => setTranscriptTitle(e.target.value)}
                placeholder="Optional transcript title"
                className="h-9 w-full sm:w-48 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs text-lab placeholder:text-lab-subtle outline-none focus-accent"
              />
              {recording ? (
                <button
                  type="button"
                  onClick={handleStopRecording}
                  className="flex h-9 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap tabular-nums"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Stop &amp; transcribe ({mm}:{ss})</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy === 'transcribe'}
                  onClick={() => void handleStartRecording()}
                  className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                >
                  <Mic className="h-3.5 w-3.5" />
                  <span>{busy === 'transcribe' ? 'Transcribing...' : 'Record voice note'}</span>
                </button>
              )}
              <button
                type="button"
                disabled={busy === 'transcribe' || recording}
                onClick={() => audioFileRef.current?.click()}
                className="flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3.5 text-xs font-medium text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Transcribe audio file</span>
              </button>
            </div>
          </div>
          {busy === 'transcribe' && (
            <p className="mt-2.5 text-xs text-accent font-medium">
              Transcribing audio with Gemini 3.5 Transcribe and saving to your library...
            </p>
          )}
        </section>

        {/* Universal Link Reader, Transcribe URL & Direct Media Download Bar */}
        <form onSubmit={handleImportUrl} className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="flex flex-1 items-center gap-2 rounded-xl border border-lab-strong bg-lab-surface px-3">
              <Link2 className="h-4 w-4 shrink-0 text-lab-subtle" />
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Paste any public link (article, Telegram preview, YouTube metadata, or direct .mp3/.mp4)"
                className="h-11 w-full bg-transparent text-sm text-lab placeholder:text-lab-subtle outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={Boolean(busy) || !urlInput.trim()}
                className="h-11 shrink-0 rounded-xl bg-accent px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                {busy === 'url' ? 'Reading...' : 'Read link'}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !urlInput.trim()}
                onClick={() => void handleTranscribeUrl()}
                className="h-11 shrink-0 rounded-xl border border-lab-strong bg-lab-surface px-3.5 text-xs font-medium text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
              >
                {busy === 'transcribe-url' ? 'Transcribing...' : 'Transcribe link'}
              </button>
              <button
                type="button"
                disabled={Boolean(busy) || !urlInput.trim()}
                onClick={() => void handleDownloadMediaUrl()}
                className="h-11 shrink-0 rounded-xl border border-lab-strong bg-lab-surface px-3.5 text-xs font-medium text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
              >
                {busy === 'media-download' ? 'Downloading...' : 'Download media'}
              </button>
            </div>
          </div>
          {notice && <p className="text-xs text-accent">{notice}</p>}
        </form>

        {showCreator && (
          <form
            onSubmit={handleCreateDoc}
            className="space-y-3 rounded-xl border border-lab bg-lab-surface p-5"
          >
            <input
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Document title"
              className="h-10 w-full rounded-lg border border-lab-strong bg-lab-surface px-3 text-sm outline-none focus-accent border-lab"
            />
            <textarea
              required
              rows={5}
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              placeholder="Write Markdown or plain text content..."
              className="w-full rounded-lg border border-lab-strong bg-lab-surface p-3 text-sm outline-none focus-accent border-lab"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={busy === 'create'}
                className="h-9 rounded-lg bg-accent px-4 text-xs font-semibold"
              >
                {busy === 'create' ? 'Saving...' : 'Save document'}
              </button>
              <button
                type="button"
                onClick={() => setShowCreator(false)}
                className="h-9 rounded-lg px-3 text-xs font-medium text-lab-muted hover-lab"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {error && (
          <p className="text-sm text-red-700 dark:text-red-400" role="alert">
            {error}
          </p>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {/* Library */}
          <div className="flex max-h-72 lg:max-h-[calc(100dvh-16rem)] flex-col rounded-xl border border-lab bg-lab-surface overflow-hidden lg:col-span-5">
            <div className="flex shrink-0 items-center gap-2 border-b border-lab px-3 py-2.5">
              <Search className="h-4 w-4 shrink-0 text-lab-subtle" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search library..."
                className="w-full bg-transparent text-sm text-lab placeholder:text-lab-subtle outline-none"
              />
            </div>
            {filtered.length === 0 ? (
              <div className="p-8 text-center text-xs text-lab-subtle">
                No documents yet. Upload a file, import a URL, or create one.
              </div>
            ) : (
              <ul className="flex-1 overflow-y-auto divide-y divide-lab">
                {filtered.map((doc) => (
                  <li key={doc.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(doc.id)}
                      className={`w-full px-4 py-3 text-left transition-colors ${
                        selected?.id === doc.id
                          ? 'bg-accent-soft'
                          : 'hover-lab'
                      }`}
                    >
                      <p className="truncate text-sm font-medium text-lab">
                        {doc.title}
                      </p>
                      <p className="mt-0.5 text-xs text-lab-subtle tabular-nums">
                        {doc.sourceType.replace('_', ' ')} · {formatBytes(doc.sizeBytes)} · {formatRelativeTime(doc.updatedAt)}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Inspector */}
          <div className="lg:col-span-7">
            {selected ? (
              <section className="rounded-xl border border-lab bg-lab-surface p-5 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold text-lab">
                      {selected.title}
                    </h2>
                    <p className="mt-1 text-xs text-lab-subtle font-mono tabular-nums">
                      {selected.sourceType === 'transcript' ? 'Transcript · ' : ''}
                      {selected.transcribedByModel ? `${selected.transcribedByModel} · ` : ''}
                      {formatBytes(selected.sizeBytes)} · SHA-256 {selected.sha256.slice(0, 12)}
                    </p>
                    {selected.sourceUrl && safeExternalUrl(selected.sourceUrl) && (
                      <a
                        href={safeExternalUrl(selected.sourceUrl)!}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-block text-xs text-accent hover:underline dark:text-blue-400 break-all"
                      >
                        {selected.sourceUrl}
                      </a>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(selected.id)}
                    aria-label="Delete document"
                    className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-100 hover:text-red-600 dark:hover:bg-neutral-800"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-b border-lab pb-4">
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleAnalyze(selected.id, 'summarize')}
                    className="h-9 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-medium text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
                  >
                    {busy === 'summarize' ? 'Summarizing...' : 'Summarize'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void handleAnalyze(selected.id, 'extract')}
                    className="h-9 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-medium text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
                  >
                    {busy === 'extract' ? 'Extracting...' : 'Extract key points'}
                  </button>
                  <a
                    href={`/api/documents/${selected.id}/export-pdf`}
                    className="flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-semibold whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Export PDF</span>
                  </a>
                  <a
                    href={`/api/documents/${selected.id}/export-pptx`}
                    className="flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3.5 text-xs font-semibold text-lab hover-lab whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Export PPTX</span>
                  </a>
                  {selected.sourceType === 'transcript' && !editingTranscript && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftTranscript(selected.contentText);
                        setEditingTranscript(true);
                        setNotice('');
                      }}
                      className="flex h-9 items-center gap-1.5 rounded-lg border border-accent/50 bg-accent-soft px-3 text-xs font-semibold text-accent whitespace-nowrap"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      <span>Edit &amp; teach speech</span>
                    </button>
                  )}
                </div>

                {selected.summary && (
                  <div>
                    <h3 className="text-xs font-semibold text-lab-muted">
                      Summary
                    </h3>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-lab-muted">
                      {selected.summary}
                    </p>
                  </div>
                )}

                {selected.extractedPoints && selected.extractedPoints.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold text-lab-muted">
                      Extracted points
                    </h3>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-lab-muted">
                      {selected.extractedPoints.map((pt, i) => (
                        <li key={i}>{pt}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-lab-muted">
                      {editingTranscript ? 'Correct transcript to teach Rare' : 'Content preview'}
                    </h3>
                    {editingTranscript && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingTranscript(false)}
                          className="h-7 rounded-md border border-lab px-2.5 text-[11px] font-medium text-lab-muted hover-lab"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={busy === 'save-transcript'}
                          onClick={async () => {
                            setBusy('save-transcript');
                            setError('');
                            try {
                              const res = await apiFetch<{
                                document: DocumentItem;
                                learnedPairs: Array<{ fromPhrase: string; toPhrase: string }>;
                              }>(`/api/documents/${selected.id}/transcript`, {
                                method: 'PATCH',
                                body: JSON.stringify({ contentText: draftTranscript, learnFromEdit: true }),
                              });
                              upsertDoc(res.document);
                              setEditingTranscript(false);
                              setNotice(
                                res.learnedPairs.length > 0
                                  ? `Saved transcript and learned ${res.learnedPairs.length} correction(s): ${res.learnedPairs.map((p) => `"${p.fromPhrase}" → "${p.toPhrase}"`).join(', ')}`
                                  : 'Saved updated transcript.'
                              );
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Could not save transcript.');
                            } finally {
                              setBusy('');
                            }
                          }}
                          className="bg-accent inline-flex h-7 items-center gap-1 rounded-md px-3 text-[11px] font-semibold disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          <span>{busy === 'save-transcript' ? 'Learning...' : 'Save & teach Rare'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                  {editingTranscript ? (
                    <textarea
                      rows={12}
                      value={draftTranscript}
                      onChange={(e) => setDraftTranscript(e.target.value)}
                      className="mt-2 w-full rounded-lg border border-accent/50 bg-lab-muted p-4 text-xs leading-relaxed text-lab outline-none"
                    />
                  ) : (
                    <pre className="mt-1.5 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-lab bg-lab-muted p-4 text-xs leading-relaxed text-lab">
                      {selected.contentText}
                    </pre>
                  )}
                </div>
              </section>
            ) : (
              <div className="rounded-xl border border-lab bg-lab-surface p-10 text-center text-sm text-lab-subtle">
                Select a document to inspect, analyze, or export as PDF.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
