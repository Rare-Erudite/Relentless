import { useState, type FormEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Download, ExternalLink, Search } from 'lucide-react';
import type { DocumentItem, ResearchReport } from '../types.ts';
import { apiFetch, formatRelativeTime, safeExternalUrl } from '../lib/api.ts';

interface ResearchWorkspaceProps {
  reports: ResearchReport[];
  onReportsChange: (reports: ResearchReport[]) => void;
  onDocumentAdded: (doc: DocumentItem) => void;
}

export function ResearchWorkspace({
  reports,
  onReportsChange,
  onDocumentAdded,
}: ResearchWorkspaceProps) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(reports[0]?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const selected = reports.find((r) => r.id === selectedId) || reports[0] || null;

  async function handleRunResearch(e: FormEvent) {
    e.preventDefault();
    if (query.trim().length < 4 || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ report: ResearchReport; document: DocumentItem }>('/api/research', {
        method: 'POST',
        body: JSON.stringify({ query: query.trim() }),
      });
      setQuery('');
      onReportsChange([res.report, ...reports]);
      onDocumentAdded(res.document);
      setSelectedId(res.report.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Research request failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 pb-8 sm:px-8">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
            Grounded Research
          </h1>
          <p className="mt-1 text-sm text-lab-subtle">
            Search the live web, compare evidence with clickable citations, and separate verified findings from open uncertainties.
          </p>
        </div>

        <form onSubmit={handleRunResearch} className="flex flex-col gap-2 sm:flex-row">
          <div className="flex flex-1 items-center gap-2 rounded-xl border border-lab-strong bg-lab-surface px-3">
            <Search className="h-4 w-4 shrink-0 text-neutral-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ask a research question (e.g., Compare Android Accessibility API limits on Android 15 vs 16)"
              className="h-11 w-full bg-transparent text-sm outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busy || query.trim().length < 4}
            className="h-11 shrink-0 rounded-xl bg-accent px-5 text-sm font-semibold disabled:opacity-50 whitespace-nowrap"
          >
            {busy ? 'Researching...' : 'Run research'}
          </button>
        </form>

        {error && (
          <p className="text-sm text-red-700 dark:text-red-400" role="alert">
            {error}
          </p>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          <div className="flex max-h-72 lg:max-h-[calc(100dvh-16rem)] flex-col rounded-xl border border-lab bg-lab-surface overflow-hidden lg:col-span-4">
            <div className="shrink-0 border-b border-lab px-4 py-3 text-xs font-medium text-lab-subtle">
              Saved reports ({reports.length})
            </div>
            {reports.length === 0 ? (
              <p className="p-6 text-xs text-lab-subtle">
                No reports yet. Submit a question above to generate a cited report.
              </p>
            ) : (
              <ul className="flex-1 overflow-y-auto divide-y divide-lab">
                {reports.map((report) => (
                  <li key={report.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(report.id)}
                      className={`w-full px-4 py-3 text-left transition-colors ${
                        selected?.id === report.id
                          ? 'bg-accent-soft'
                          : 'hover-lab'
                      }`}
                    >
                      <p className="line-clamp-2 text-sm font-medium text-lab">
                        {report.title}
                      </p>
                      <p className="mt-1 text-xs text-lab-subtle tabular-nums">
                        {report.sources.length} source(s) · {formatRelativeTime(report.createdAt)}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="lg:col-span-8">
            {selected ? (
              <article className="rounded-xl border border-lab bg-lab-surface p-6 space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-lab pb-4">
                  <div>
                    <h2 className="text-lg font-semibold text-lab">
                      {selected.title}
                    </h2>
                    <p className="mt-1 text-xs text-lab-subtle font-mono">
                      {selected.modelUsed} · {selected.sources.length} verified citation(s)
                    </p>
                  </div>
                  {selected.documentId && (
                    <a
                      href={`/api/documents/${selected.documentId}/export-pdf`}
                      className="flex h-9 items-center gap-1.5 rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-medium text-lab hover-lab whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export PDF</span>
                    </a>
                  )}
                </div>

                {(selected.confirmedFacts.length > 0 || selected.uncertainties.length > 0) && (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 border-b border-lab pb-5">
                    <div>
                      <h3 className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        Verified findings
                      </h3>
                      <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-lab-muted">
                        {selected.confirmedFacts.map((fact, idx) => (
                          <li key={idx}>{fact}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h3 className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                        Uncertainties &amp; limits
                      </h3>
                      <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-lab-muted">
                        {selected.uncertainties.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                <div className="space-y-3 text-sm leading-relaxed text-lab [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:text-base [&_h2]:font-semibold [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{selected.reportMarkdown}</ReactMarkdown>
                </div>

                <div className="border-t border-lab pt-4">
                  <h3 className="text-xs font-semibold text-lab-muted">
                    Cited sources
                  </h3>
                  {selected.sources.length === 0 ? (
                    <p className="mt-1.5 text-xs text-neutral-500">No external URL citations returned for this query.</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {selected.sources.map((src, i) => {
                        const safe = safeExternalUrl(src.url);
                        if (!safe) return null;
                        return (
                          <li key={i}>
                            <a
                              href={safe}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs text-accent hover:underline dark:text-blue-400 break-all"
                            >
                              <ExternalLink className="h-3 w-3 shrink-0" />
                              <span>{src.title || src.domain || src.url}</span>
                            </a>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </article>
            ) : (
              <div className="rounded-xl border border-lab bg-lab-surface p-10 text-center text-sm text-lab-subtle">
                Run a research query to generate a structured, source-cited report.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
