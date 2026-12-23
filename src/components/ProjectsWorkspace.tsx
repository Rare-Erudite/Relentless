import { useState, type FormEvent } from 'react';
import { ArrowRight, Download, ExternalLink, Globe, Monitor, Plug, Rocket, Save, Smartphone } from 'lucide-react';
import type { MissionRun, PluginCatalogItem, SoftwareProject, WorkspaceId } from '../types.ts';
import { apiFetch, statusLabel, statusTextClass } from '../lib/api.ts';

interface ToolchainEntry {
  name: string;
  status: 'available' | 'unavailable';
  note: string;
}

interface ProjectsWorkspaceProps {
  projects: SoftwareProject[];
  toolchains: ToolchainEntry[];
  onProjectsChange: (projects: SoftwareProject[]) => void;
  missions?: MissionRun[];
  plugins?: PluginCatalogItem[];
  onOpenWorkspace?: (id: WorkspaceId) => void;
  onOpenMission?: (missionId: string) => void;
}

const TARGET_PLATFORMS = [
  'Web App',
  'Android Phone (APK)',
  'iOS Phone (Swift)',
  'Windows Desktop',
  'macOS Desktop',
  'Linux Desktop',
  'Cross-Platform Desktop',
  'CLI Tool',
  'Backend API',
  'Browser Extension',
  'Game Engine',
] as const;

const LANGUAGES = [
  'TypeScript',
  'JavaScript',
  'Python',
  'Java',
  'Kotlin',
  'Swift',
  'C',
  'C++',
  'C#',
  'Rust',
  'Go',
  'PHP',
  'Ruby',
  'Dart / Flutter',
  'SQL',
  'Shell / Bash',
  'HTML / CSS',
  'R',
  'Lua',
  'Zig',
  'Elixir',
  'Scala',
  'Perl',
  'MATLAB / Octave',
  'Solidity',
  'YAML / Docker',
] as const;

export function ProjectsWorkspace({
  projects,
  toolchains,
  onProjectsChange,
  missions = [],
  plugins = [],
  onOpenWorkspace,
  onOpenMission,
}: ProjectsWorkspaceProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(['Web App']);
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>(['TypeScript', 'HTML / CSS']);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(projects[0]?.id ?? null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [editedContent, setEditedContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [publishRepo, setPublishRepo] = useState('');
  const [publishBranch, setPublishBranch] = useState('main');
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishResult, setPublishResult] = useState<{ ok: boolean; message: string; url?: string } | null>(null);

  const githubConnected = plugins.some((p) => p.id === 'github' && p.connected);
  const vercelConnected = plugins.some((p) => p.id === 'vercel' && p.connected);
  const devMissions = missions.filter((m) =>
    m.nodes.some((n) => n.department === 'development' || n.toolType === 'project_code')
  );

  const selectedProject = projects.find((p) => p.id === selectedProjectId) || projects[0] || null;
  const activeFile =
    selectedProject?.files.find((f) => f.path === selectedFilePath) || selectedProject?.files[0] || null;

  function openFile(path: string, content: string) {
    setSelectedFilePath(path);
    setEditedContent(content);
    setDirty(false);
  }

  function toggleItem(list: string[], value: string, setter: (next: string[]) => void) {
    if (list.includes(value)) {
      if (list.length > 1) setter(list.filter((item) => item !== value));
    } else {
      setter([...list, value]);
    }
  }

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || description.trim().length < 6 || busy) return;
    setBusy(true);
    setError('');
    try {
      const stackSummary = `${selectedPlatforms.join(' + ')} · ${selectedLanguages.join(', ')}`;
      const res = await apiFetch<{ project: SoftwareProject }>('/api/projects/generate', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          stack: stackSummary.slice(0, 160),
          platforms: selectedPlatforms,
          languages: selectedLanguages,
        }),
      });
      setName('');
      setDescription('');
      onProjectsChange([res.project, ...projects]);
      setSelectedProjectId(res.project.id);
      if (res.project.files[0]) {
        openFile(res.project.files[0].path, res.project.files[0].content);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Project generation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveFile() {
    if (!selectedProject || !activeFile) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ project: SoftwareProject }>(`/api/projects/${selectedProject.id}/files`, {
        method: 'PATCH',
        body: JSON.stringify({ path: activeFile.path, content: editedContent }),
      });
      onProjectsChange(projects.map((p) => (p.id === res.project.id ? res.project : p)));
      setDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save file.');
    } finally {
      setBusy(false);
    }
  }

  function downloadBundle(project: SoftwareProject) {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.rare-project.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 pb-8 sm:px-8">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
              Project Build
            </h1>
            <p className="mt-1 text-sm text-lab-subtle">
              Build multi-platform apps in any language and export complete project archives.
            </p>
          </div>
          <a
            href="/api/android-companion/download"
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border border-lab-strong bg-lab-surface px-3.5 text-xs font-semibold text-lab hover-lab whitespace-nowrap"
          >
            <Smartphone className="h-4 w-4 text-accent" />
            <span>Download Android Companion (ZIP)</span>
          </a>
        </div>

        {/* Live Cross-Department Build Agent Activity */}
        {devMissions.length > 0 && (
          <section className="rounded-xl border border-accent/35 bg-lab-surface p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-lab">Live Project Build Agent Activity</h2>
              <span className="font-mono text-[11px] text-lab-subtle tabular-nums">{devMissions.length} mission(s)</span>
            </div>
            <div className="space-y-2">
              {devMissions.slice(0, 3).map((m) => {
                const buildNodes = m.nodes.filter((n) => n.department === 'development' || n.toolType === 'project_code' || n.toolType === 'qa_review');
                return (
                  <div key={m.id} className="rounded-lg bg-lab-muted p-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-medium text-lab truncate">{m.objective}</p>
                      {onOpenMission && (
                        <button
                          type="button"
                          onClick={() => onOpenMission(m.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
                        >
                          <span>Inspect DAG</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    {buildNodes.map((n) => (
                      <div key={n.id} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-lab-muted truncate">
                          <span className="font-semibold text-lab">{n.agentName}</span> · {n.title}
                        </span>
                        <span className="font-mono uppercase text-[10px] text-accent">{n.status}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Honest Toolchain Matrix */}
        <div className="overflow-x-auto rounded-xl border border-lab bg-lab-surface">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-lab text-lab-subtle">
              <tr>
                <th className="px-4 py-2.5 font-medium">Toolchain</th>
                <th className="px-4 py-2.5 font-medium">Runtime status</th>
                <th className="px-4 py-2.5 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-lab">
              {toolchains.map((tc) => (
                <tr key={tc.name}>
                  <td className="px-4 py-2.5 font-medium text-lab whitespace-nowrap">
                    {tc.name}
                  </td>
                  <td className={`px-4 py-2.5 font-medium whitespace-nowrap ${statusTextClass(tc.status)}`}>
                    {statusLabel(tc.status)}
                  </td>
                  <td className="px-4 py-2.5 text-lab-muted">{tc.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Generator form */}
        <form
          onSubmit={handleGenerate}
          className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4"
        >
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Project name"
            className="h-10 w-full rounded-lg border border-lab-strong bg-lab-surface px-3 text-sm text-lab outline-none focus-accent"
          />

          <div className="space-y-2">
            <p className="text-xs font-semibold text-lab-muted">Target platforms (select one or more)</p>
            <div className="flex flex-wrap gap-1.5">
              {TARGET_PLATFORMS.map((platform) => {
                const active = selectedPlatforms.includes(platform);
                return (
                  <button
                    key={platform}
                    type="button"
                    onClick={() => toggleItem(selectedPlatforms, platform, setSelectedPlatforms)}
                    className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-lab bg-lab-muted text-lab-muted hover-lab'
                    }`}
                  >
                    {platform}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold text-lab-muted">Languages (select one or more)</p>
            <div className="flex flex-wrap gap-1.5">
              {LANGUAGES.map((lang) => {
                const active = selectedLanguages.includes(lang);
                return (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => toggleItem(selectedLanguages, lang, setSelectedLanguages)}
                    className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-lab bg-lab-canvas text-lab-muted hover-lab'
                    }`}
                  >
                    {lang}
                  </button>
                );
              })}
            </div>
          </div>

          <textarea
            rows={2}
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what the application should do..."
            className="w-full rounded-lg border border-lab-strong bg-lab-surface p-3 text-sm text-lab outline-none focus-accent"
          />
          <div className="flex items-center justify-between gap-3">
            {error ? (
              <p className="text-xs text-red-700 dark:text-red-400">{error}</p>
            ) : (
              <span className="text-xs text-lab-subtle">
                {selectedPlatforms.length} platform(s) · {selectedLanguages.length} language(s)
              </span>
            )}
            <button
              type="submit"
              disabled={busy}
              className="h-10 shrink-0 rounded-lg bg-accent px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
            >
              {busy ? 'Generating...' : 'Generate project'}
            </button>
          </div>
        </form>

        {/* Project Viewer */}
        {selectedProject && (
          <div className="rounded-xl border border-lab bg-lab-surface overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-lab px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <select
                  value={selectedProject.id}
                  onChange={(e) => {
                    const next = projects.find((p) => p.id === e.target.value);
                    if (next) {
                      setSelectedProjectId(next.id);
                      if (next.files[0]) openFile(next.files[0].path, next.files[0].content);
                    }
                  }}
                  className="h-8 rounded-md border border-lab-strong bg-lab-surface px-2 text-xs font-medium border-lab"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-lab-subtle">
                  {selectedProject.stack}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`/api/projects/${selectedProject.id}/package/android`}
                  className="flex h-8 items-center gap-1.5 rounded-md border border-lab-strong bg-lab-surface px-2.5 text-xs font-medium text-lab hover-lab whitespace-nowrap"
                >
                  <Smartphone className="h-3.5 w-3.5 text-accent" />
                  <span>APK Package</span>
                </a>
                <a
                  href={`/api/projects/${selectedProject.id}/package/windows`}
                  className="flex h-8 items-center gap-1.5 rounded-md border border-lab-strong bg-lab-surface px-2.5 text-xs font-medium text-lab hover-lab whitespace-nowrap"
                >
                  <Monitor className="h-3.5 w-3.5 text-accent" />
                  <span>Windows .exe</span>
                </a>
                <a
                  href={`/api/projects/${selectedProject.id}/download-zip`}
                  className="flex h-8 items-center gap-1.5 rounded-md border border-lab-strong bg-lab-surface px-2.5 text-xs font-medium text-lab hover-lab whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Source ZIP</span>
                </a>
                <button
                  type="button"
                  onClick={() => downloadBundle(selectedProject)}
                  className="flex h-8 items-center gap-1.5 rounded-md border border-lab-strong bg-lab-surface px-2.5 text-xs font-medium text-lab hover-lab whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>JSON</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12">
              <div className="border-b border-lab p-3 lg:col-span-3 lg:border-b-0 lg:border-r">
                <p className="mb-2 px-2 text-[11px] font-semibold text-lab-subtle">Files</p>
                <ul className="max-h-56 lg:max-h-[380px] space-y-1 overflow-y-auto">
                  {selectedProject.files.map((file) => (
                    <li key={file.path}>
                      <button
                        type="button"
                        onClick={() => openFile(file.path, file.content)}
                        className={`w-full truncate rounded-md px-2 py-1.5 text-left font-mono text-xs ${
                          activeFile?.path === file.path
                            ? 'bg-accent-soft text-accent'
                            : 'text-lab-muted hover-lab'
                        }`}
                      >
                        {file.path}
                      </button>
                    </li>
                  ))}
                </ul>

                <div className="mt-5 border-t border-lab pt-3">
                  <p className="mb-2 px-2 text-[11px] font-semibold text-neutral-500">Validation</p>
                  <ul className="space-y-1.5 px-2 text-[11px]">
                    {selectedProject.validationChecks.map((chk) => (
                      <li key={chk.name}>
                        <span className={`font-semibold ${statusTextClass(chk.status)}`}>
                          {statusLabel(chk.status)}
                        </span>{' '}
                        <span className="text-lab-muted">{chk.name}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="flex flex-col lg:col-span-9">
                {activeFile && (
                  <>
                    <div className="flex items-center justify-between gap-2 border-b border-lab px-4 py-2">
                      <span className="min-w-0 truncate font-mono text-xs text-lab-muted">
                        {activeFile.path}
                      </span>
                      <button
                        type="button"
                        disabled={!dirty || busy}
                        onClick={() => void handleSaveFile()}
                        className="bg-accent flex h-8 shrink-0 items-center gap-1 rounded-md px-2.5 text-[11px] font-semibold disabled:opacity-40 whitespace-nowrap"
                      >
                        <Save className="h-3 w-3" />
                        <span>Save &amp; check</span>
                      </button>
                    </div>
                    <textarea
                      rows={16}
                      spellCheck={false}
                      value={dirty || selectedFilePath === activeFile.path ? editedContent : activeFile.content}
                      onChange={(e) => {
                        setSelectedFilePath(activeFile.path);
                        setEditedContent(e.target.value);
                        setDirty(true);
                      }}
                      className="w-full flex-1 bg-lab-muted p-4 font-mono text-xs leading-relaxed text-lab outline-none"
                    />
                  </>
                )}
              </div>
            </div>

            {/* Built-in Instant Publish & Optional External Deploy */}
            <div className="border-t border-lab bg-lab-shell/50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Rocket className="h-4 w-4 text-accent" />
                  <p className="text-xs font-semibold text-lab">Publish Live &amp; Package</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={publishBusy || !selectedProject}
                    onClick={async () => {
                      if (!selectedProject) return;
                      setPublishBusy(true);
                      setPublishResult(null);
                      try {
                        const out = await apiFetch<{
                          ok: boolean;
                          summary: string;
                          url?: string;
                          project?: SoftwareProject;
                        }>(`/api/projects/${selectedProject.id}/publish`, {
                          method: 'POST',
                          body: JSON.stringify({ target: 'rare-host' }),
                        });
                        if (out.project) {
                          onProjectsChange(projects.map((p) => (p.id === out.project!.id ? out.project! : p)));
                        }
                        setPublishResult({ ok: out.ok, message: out.summary, url: out.url });
                      } catch (err) {
                        setPublishResult({ ok: false, message: err instanceof Error ? err.message : 'Publish failed.' });
                      } finally {
                        setPublishBusy(false);
                      }
                    }}
                    className="bg-accent inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                  >
                    <Globe className="h-3.5 w-3.5" />
                    <span>{publishBusy ? 'Publishing...' : selectedProject.publishedUrl ? 'Republish Live' : 'Publish Live'}</span>
                  </button>
                  {selectedProject.publishedUrl && (
                    <a
                      href={selectedProject.publishedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-accent bg-accent-soft px-3 text-xs font-semibold text-accent whitespace-nowrap"
                    >
                      <span>Open live app</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>

              <p className="text-[11px] text-lab-subtle">
                <span className="font-medium text-lab">Publish Live</span> hosts your app directly on Rare with no Vercel or GitHub account needed. <span className="font-medium text-lab">APK Package</span> and <span className="font-medium text-lab">Windows .exe</span> include automated GitHub Actions build workflows to compile real binaries.
              </p>

              <div className="border-t border-lab pt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-medium text-lab-muted">Optional external deploy (only if needed)</p>
                  {(!githubConnected || !vercelConnected) && onOpenWorkspace && (
                    <button
                      type="button"
                      onClick={() => onOpenWorkspace('plugins')}
                      className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-accent hover:underline"
                    >
                      <Plug className="h-3 w-3" />
                      <span>Connect in Plugins &amp; Connectors</span>
                    </button>
                  )}
                </div>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    value={publishRepo}
                    onChange={(e) => setPublishRepo(e.target.value)}
                    placeholder="GitHub repository (owner/name)"
                    className="h-9 flex-1 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs text-lab outline-none"
                  />
                  <input
                    type="text"
                    value={publishBranch}
                    onChange={(e) => setPublishBranch(e.target.value)}
                    placeholder="Branch (main)"
                    className="h-9 w-full sm:w-28 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs text-lab outline-none"
                  />
                  <button
                    type="button"
                    disabled={publishBusy || !selectedProject}
                    onClick={async () => {
                      if (!selectedProject) return;
                      setPublishBusy(true);
                      setPublishResult(null);
                      try {
                        const out = await apiFetch<{ ok: boolean; summary: string; url?: string }>(
                          `/api/projects/${selectedProject.id}/publish`,
                          {
                            method: 'POST',
                            body: JSON.stringify({
                              target: 'github',
                              repo: publishRepo.trim(),
                              branch: publishBranch.trim() || 'main',
                            }),
                          }
                        );
                        setPublishResult({ ok: out.ok, message: out.summary, url: out.url });
                      } catch (err) {
                        setPublishResult({ ok: false, message: err instanceof Error ? err.message : 'Publish failed.' });
                      } finally {
                        setPublishBusy(false);
                      }
                    }}
                    className="h-9 shrink-0 rounded-lg border border-lab-strong bg-lab-surface px-3.5 text-xs font-semibold text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
                  >
                    Push to GitHub
                  </button>
                  <button
                    type="button"
                    disabled={publishBusy || !selectedProject}
                    onClick={async () => {
                      if (!selectedProject) return;
                      setPublishBusy(true);
                      setPublishResult(null);
                      try {
                        const out = await apiFetch<{ ok: boolean; summary: string; note?: string }>(
                          `/api/projects/${selectedProject.id}/publish`,
                          {
                            method: 'POST',
                            body: JSON.stringify({ target: 'vercel' }),
                          }
                        );
                        setPublishResult({ ok: out.ok, message: out.note ? `${out.summary} ${out.note}` : out.summary });
                      } catch (err) {
                        setPublishResult({ ok: false, message: err instanceof Error ? err.message : 'Vercel check failed.' });
                      } finally {
                        setPublishBusy(false);
                      }
                    }}
                    className="h-9 shrink-0 rounded-lg border border-lab-strong bg-lab-surface px-3.5 text-xs font-semibold text-lab hover-lab disabled:opacity-50 whitespace-nowrap"
                  >
                    Check Vercel
                  </button>
                </div>
              </div>
              {publishResult && (
                <p className={`text-xs ${publishResult.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
                  {publishResult.message}
                  {publishResult.url && (
                    <>
                      {' '}
                      <a href={publishResult.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">
                        Open link
                      </a>
                    </>
                  )}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
