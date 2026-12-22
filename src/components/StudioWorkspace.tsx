import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  Film,
  Headphones,
  Loader2,
  Palette,
  Pause,
  Play,
  Presentation,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { DocumentItem, StudioArtifact, StudioArtifactType } from '../types.ts';
import { apiFetch, formatRelativeTime } from '../lib/api.ts';

type StudioMode = 'notebook' | 'slides' | 'graphics' | 'video';

interface StudioWorkspaceProps {
  artifacts: StudioArtifact[];
  onArtifactsChange: (items: StudioArtifact[]) => void;
  documents: DocumentItem[];
  accentColor: string;
}

export function StudioWorkspace({
  artifacts,
  onArtifactsChange,
  documents,
  accentColor,
}: StudioWorkspaceProps) {
  const [mode, setMode] = useState<StudioMode>('notebook');
  const [notebookKind, setNotebookKind] = useState<'notebook_guide' | 'podcast_overview' | 'quiz_flashcards'>('notebook_guide');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [palette, setPalette] = useState(accentColor || 'blue');
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(artifacts[0]?.id ?? null);
  const [generating, setGenerating] = useState(false);
  const [generatingImage, setGeneratingImage] = useState(false);
  const [error, setError] = useState('');
  const [editSvg, setEditSvg] = useState('');
  const [savingSvg, setSavingSvg] = useState(false);
  const [playingScene, setPlayingScene] = useState<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const selected = useMemo(
    () => artifacts.find((a) => a.id === selectedId) || artifacts[0] || null,
    [artifacts, selectedId]
  );

  useEffect(() => {
    if (selected?.svgMarkup) {
      setEditSvg(selected.svgMarkup);
    } else {
      setEditSvg('');
    }
    setPlayingScene(null);
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [selected?.id, selected?.svgMarkup]);

  useEffect(() => {
    setPalette(accentColor || 'blue');
  }, [accentColor]);

  function toggleDoc(id: string) {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : prev.length >= 5 ? prev : [...prev, id]
    );
  }

  function resolvedType(): StudioArtifactType {
    if (mode === 'notebook') return notebookKind;
    if (mode === 'slides') return 'slides_deck';
    if (mode === 'graphics') return 'graphic_canvas';
    return 'video_storyboard';
  }

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (prompt.trim().length < 3 || generating) return;
    setGenerating(true);
    setError('');
    try {
      const res = await apiFetch<{ artifact: StudioArtifact }>('/api/studio/generate', {
        method: 'POST',
        body: JSON.stringify({
          type: resolvedType(),
          title: title.trim() || undefined,
          prompt: prompt.trim(),
          sourceDocumentIds: selectedDocIds,
          palette,
        }),
      });
      const updated = [res.artifact, ...artifacts];
      onArtifactsChange(updated);
      setSelectedId(res.artifact.id);
      setPrompt('');
      setTitle('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleGenerateImage() {
    if (prompt.trim().length < 3 || generatingImage) return;
    setGeneratingImage(true);
    setError('');
    try {
      const res = await apiFetch<{ artifact: StudioArtifact }>('/api/studio/generate-image', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim() || undefined,
          prompt: prompt.trim(),
        }),
      });
      onArtifactsChange([res.artifact, ...artifacts]);
      setSelectedId(res.artifact.id);
      setPrompt('');
      setTitle('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image generation failed.');
    } finally {
      setGeneratingImage(false);
    }
  }

  async function handleSaveSvg() {
    if (!selected || !editSvg.trim() || savingSvg) return;
    setSavingSvg(true);
    setError('');
    try {
      const res = await apiFetch<{ artifact: StudioArtifact }>(`/api/studio/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ svgMarkup: editSvg }),
      });
      onArtifactsChange(artifacts.map((a) => (a.id === res.artifact.id ? res.artifact : a)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save graphic.');
    } finally {
      setSavingSvg(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await apiFetch(`/api/studio/${id}`, { method: 'DELETE' });
      const next = artifacts.filter((a) => a.id !== id);
      onArtifactsChange(next);
      if (selectedId === id) setSelectedId(next[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  function downloadSvg(art: StudioArtifact) {
    const svg = art.svgMarkup || editSvg;
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${art.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'rare-graphic'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadPng(art: StudioArtifact) {
    const svg = art.svgMarkup || editSvg;
    if (!svg) return;
    const img = new Image();
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 675;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, 1200, 675);
        canvas.toBlob((pngBlob) => {
          if (!pngBlob) return;
          const pngUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement('a');
          a.href = pngUrl;
          a.download = `${art.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'rare-graphic'}.png`;
          a.click();
          URL.revokeObjectURL(pngUrl);
        }, 'image/png');
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  function startStoryboardPreview(art: StudioArtifact) {
    const scenes = art.scenes || [];
    if (!scenes.length) return;
    if (playingScene !== null) {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      setPlayingScene(null);
      return;
    }
    const step = (idx: number) => {
      if (idx >= scenes.length) {
        setPlayingScene(null);
        return;
      }
      setPlayingScene(idx);
      const ms = Math.max(2200, Math.min(7000, scenes[idx].durationSec * 800));
      timerRef.current = window.setTimeout(() => step(idx + 1), ms);
    };
    step(0);
  }

  const modeTabs: Array<{ id: StudioMode; label: string; icon: typeof BookOpen }> = [
    { id: 'notebook', label: 'Study & Audio', icon: BookOpen },
    { id: 'slides', label: 'Slides', icon: Presentation },
    { id: 'graphics', label: 'Graphics', icon: Palette },
    { id: 'video', label: 'Storyboard', icon: Film },
  ];

  const typeLabel = (t: StudioArtifactType) =>
    ({
      notebook_guide: 'Study guide',
      podcast_overview: 'Audio overview',
      quiz_flashcards: 'Quiz & cards',
      slides_deck: 'Slide deck',
      graphic_canvas: 'Graphic',
      video_storyboard: 'Storyboard',
    })[t];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      {/* Left Studio Generator + Saved Catalog */}
      <div className="flex w-full shrink-0 flex-col border-b border-lab bg-lab-shell lg:w-80 xl:w-[360px] lg:min-h-0 lg:border-b-0 lg:border-r lg:overflow-y-auto">
        <div className="p-4 border-b border-lab space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-lab">Rare Studio</h2>
            <span className="font-mono text-xs text-lab-subtle">{artifacts.length} saved</span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {modeTabs.map((tab) => {
              const Icon = tab.icon;
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className={`flex h-9 items-center gap-2 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
                    active ? 'border-accent bg-accent-soft text-accent' : 'border-lab bg-lab-surface text-lab-muted hover-lab'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <form onSubmit={handleGenerate} className="space-y-2.5">
            {mode === 'notebook' && (
              <select
                value={notebookKind}
                onChange={(e) => setNotebookKind(e.target.value as typeof notebookKind)}
                className="h-9 w-full rounded-lg border border-lab-strong bg-lab-surface px-2.5 text-xs font-medium text-lab"
              >
                <option value="notebook_guide">Study Guide</option>
                <option value="podcast_overview">Audio Overview</option>
                <option value="quiz_flashcards">Quiz &amp; Flashcards</option>
              </select>
            )}

            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title (optional)"
              className="h-9 w-full rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs text-lab placeholder:text-lab-subtle"
            />

            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              placeholder={
                mode === 'slides'
                  ? 'Describe the presentation topic or ask to build slides from selected documents...'
                  : mode === 'graphics'
                    ? 'Describe your poster, infographic, or thumbnail design...'
                    : mode === 'video'
                      ? 'Describe your video scenes, pacing, and story...'
                      : 'Ask for a study guide, podcast overview, or quiz...'
              }
              className="w-full resize-none rounded-lg border border-lab-strong bg-lab-surface p-2.5 text-xs text-lab placeholder:text-lab-subtle"
            />

            {mode === 'graphics' && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-lab-muted">
                <span>Palette:</span>
                {(['blue', 'purple', 'red', 'green', 'yellow'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPalette(p)}
                    className={`h-6 rounded-md border px-2 capitalize ${
                      palette === p ? 'border-accent bg-accent-soft text-accent font-semibold' : 'border-lab text-lab-muted'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}

            {documents.length > 0 && mode !== 'graphics' && (
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-lab-subtle">
                  Source documents ({selectedDocIds.length} selected)
                </p>
                <div className="max-h-24 space-y-1 overflow-y-auto rounded-lg border border-lab bg-lab-surface p-2">
                  {documents.slice(0, 12).map((doc) => (
                    <label key={doc.id} className="flex cursor-pointer items-center gap-2 text-xs text-lab">
                      <input
                        type="checkbox"
                        checked={selectedDocIds.includes(doc.id)}
                        onChange={() => toggleDoc(doc.id)}
                        className="accent-current"
                      />
                      <span className="truncate">{doc.title}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <button
                type="submit"
                disabled={generating || generatingImage || prompt.trim().length < 3}
                className="bg-accent flex h-10 w-full items-center justify-center gap-2 rounded-lg text-xs font-semibold transition-opacity disabled:opacity-50"
              >
                {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                <span>
                  {generating
                    ? 'Creating…'
                    : mode === 'graphics'
                      ? 'Create SVG Poster'
                      : `Create ${modeTabs.find((m) => m.id === mode)?.label}`}
                </span>
              </button>
              {mode === 'graphics' && (
                <button
                  type="button"
                  disabled={generating || generatingImage || prompt.trim().length < 3}
                  onClick={() => void handleGenerateImage()}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-lab-strong bg-lab-surface text-xs font-semibold text-lab hover-lab disabled:opacity-50"
                >
                  {generatingImage ? <Loader2 className="h-4 w-4 animate-spin" /> : <Palette className="h-4 w-4 text-accent" />}
                  <span>{generatingImage ? 'Generating image…' : 'Generate AI Image (Free)'}</span>
                </button>
              )}
            </div>
          </form>

          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
        </div>

        {/* Saved Studio Catalog */}
        <div className="max-h-56 lg:max-h-none lg:flex-1 p-3 space-y-1.5 overflow-y-auto">
          <p className="px-2 pb-1 text-[11px] font-medium text-lab-subtle">Studio catalog</p>
          {artifacts.length === 0 ? (
            <p className="px-2 py-4 text-xs text-lab-subtle">
              Nothing created yet. Generate a guide, podcast, deck, graphic, or video storyboard above.
            </p>
          ) : (
            artifacts.map((art) => (
              <button
                key={art.id}
                type="button"
                onClick={() => setSelectedId(art.id)}
                className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  selected?.id === art.id ? 'border-accent bg-accent-soft' : 'border-lab bg-lab-surface hover-lab'
                }`}
              >
                <p className="truncate text-xs font-semibold text-lab">{art.title}</p>
                <p className="mt-0.5 text-[11px] text-lab-subtle">
                  {typeLabel(art.type)} · {formatRelativeTime(art.updatedAt)}
                </p>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Right Preview / Editor Pane */}
      <div className="flex-1 lg:min-h-0 lg:overflow-y-auto p-4 sm:p-8 bg-lab-canvas">
        {!selected ? (
          <div className="mx-auto max-w-xl py-16 text-center">
            <h3 className="font-display text-2xl font-bold text-lab">Studio</h3>
            <p className="mt-2 text-sm text-lab-muted">
              Create study guides, audio overviews, slide decks, graphics, images, and video storyboards.
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-4xl space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-lab pb-4">
              <div className="min-w-0">
                <p className="text-xs font-medium text-accent">{typeLabel(selected.type)} · {selected.modelUsed}</p>
                <h1 className="font-display text-2xl font-bold text-lab break-words">{selected.title}</h1>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {selected.type === 'slides_deck' && (
                  <a
                    href={`/api/studio/${selected.id}/export-pptx`}
                    className="bg-accent flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download .pptx</span>
                  </a>
                )}
                {selected.type === 'graphic_canvas' && selected.imageUrl && (
                  <a
                    href={selected.imageUrl}
                    download={`${selected.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'rare-image'}.jpg`}
                    className="bg-accent flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download Image</span>
                  </a>
                )}
                {selected.type === 'graphic_canvas' && !selected.imageUrl && (
                  <>
                    <button
                      type="button"
                      onClick={() => downloadSvg(selected)}
                      className="flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-semibold text-lab hover-lab"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>SVG</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadPng(selected)}
                      className="bg-accent flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>PNG</span>
                    </button>
                  </>
                )}
                {selected.type === 'video_storyboard' && selected.scenes?.length ? (
                  <button
                    type="button"
                    onClick={() => startStoryboardPreview(selected)}
                    className="bg-accent flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold"
                  >
                    {playingScene !== null ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    <span>{playingScene !== null ? 'Stop preview' : 'Play storyboard'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => void handleDelete(selected.id)}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-lab text-lab-subtle hover:text-red-600"
                  aria-label="Delete Studio item"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            {selected.type === 'podcast_overview' && (
              <div className="rounded-xl border border-lab bg-lab-surface p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-lab">
                  <Headphones className="h-4 w-4 text-accent" />
                  <span>{selected.hasAudio ? 'Playable AI Podcast Audio (free TTS)' : 'Spoken Script Ready'}</span>
                </div>
                {selected.hasAudio ? (
                  <audio controls src={`/api/studio/${selected.id}/audio`} className="w-full" />
                ) : (
                  <p className="text-xs text-lab-muted">
                    Audio synthesis was skipped on this run (TTS quota or endpoint unavailable). The full spoken script below is ready to read aloud.
                  </p>
                )}
              </div>
            )}

            {selected.type === 'slides_deck' && selected.slides && (
              <div className="grid gap-4 sm:grid-cols-2">
                {selected.slides.map((slide, idx) => (
                  <div key={idx} className="rounded-xl border border-lab bg-lab-surface p-5 space-y-2.5">
                    <div className="flex items-center justify-between text-[11px] font-mono text-lab-subtle">
                      <span>Slide {idx + 1}</span>
                    </div>
                    <h3 className="font-display text-base font-bold text-lab">{slide.title}</h3>
                    <ul className="space-y-1.5 text-xs text-lab-muted list-disc pl-4">
                      {slide.bullets.map((b, bi) => (
                        <li key={bi}>{b}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}

            {selected.type === 'graphic_canvas' && selected.imageUrl && (
              <div className="overflow-hidden rounded-xl border border-lab bg-lab-surface p-2">
                <img
                  src={selected.imageUrl}
                  alt={selected.title}
                  className="w-full h-auto rounded-lg object-contain max-h-[540px]"
                />
              </div>
            )}

            {selected.type === 'graphic_canvas' && !selected.imageUrl && (
              <div className="space-y-4">
                <div className="overflow-hidden rounded-xl border border-lab bg-lab-surface p-3">
                  <div
                    className="w-full overflow-hidden rounded-lg [&_svg]:h-auto [&_svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: editSvg || selected.svgMarkup || '' }}
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-lab">SVG markup</label>
                    <button
                      type="button"
                      onClick={() => void handleSaveSvg()}
                      disabled={savingSvg}
                      className="flex h-8 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-medium text-lab hover-lab"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>{savingSvg ? 'Saving…' : 'Save changes'}</span>
                    </button>
                  </div>
                  <textarea
                    value={editSvg}
                    onChange={(e) => setEditSvg(e.target.value)}
                    rows={8}
                    className="w-full rounded-lg border border-lab-strong bg-lab-surface p-3 font-mono text-[11px] text-lab"
                  />
                </div>
              </div>
            )}

            {selected.type === 'video_storyboard' && selected.scenes && (
              <div className="space-y-4">
                {playingScene !== null && selected.scenes[playingScene] && (
                  <div className="rounded-2xl border border-accent bg-[#061028] p-8 text-white space-y-3">
                    <p className="font-mono text-xs text-sky-300">
                      SCENE {selected.scenes[playingScene].index} / {selected.scenes.length} · {selected.scenes[playingScene].durationSec}s · {selected.scenes[playingScene].cameraMove}
                    </p>
                    <h3 className="font-display text-2xl font-bold text-white">{selected.scenes[playingScene].title}</h3>
                    <p className="text-sm text-sky-100">{selected.scenes[playingScene].visualPrompt}</p>
                    <p className="text-xs italic text-white/80">“{selected.scenes[playingScene].narration}”</p>
                  </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  {selected.scenes.map((scene, idx) => (
                    <div
                      key={idx}
                      className={`rounded-xl border p-4 space-y-1.5 ${
                        playingScene === idx ? 'border-accent bg-accent-soft' : 'border-lab bg-lab-surface'
                      }`}
                    >
                      <p className="font-mono text-[11px] text-accent">
                        Scene {scene.index} · {scene.durationSec}s · {scene.cameraMove}
                      </p>
                      <h4 className="text-sm font-bold text-lab">{scene.title}</h4>
                      <p className="text-xs text-lab-muted">{scene.visualPrompt}</p>
                      <p className="text-xs italic text-lab-subtle">“{scene.narration}”</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-lab bg-lab-surface p-5 text-sm leading-relaxed text-lab space-y-3 [&_h1]:text-lg [&_h1]:font-bold [&_h2]:text-base [&_h2]:font-bold [&_h3]:text-sm [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:border-accent [&_blockquote]:pl-3 [&_blockquote]:text-lab-muted [&_code]:rounded [&_code]:bg-lab-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-xs">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{selected.contentMarkdown}</ReactMarkdown>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
