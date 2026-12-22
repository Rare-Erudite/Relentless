import { useState, type FormEvent } from 'react';
import type { SelfBuildProposal } from '../types.ts';
import { apiFetch, formatRelativeTime, statusLabel, statusTextClass } from '../lib/api.ts';

interface SelfBuildWorkspaceProps {
  proposals: SelfBuildProposal[];
  onProposalsChange: (proposals: SelfBuildProposal[]) => void;
}

export function SelfBuildWorkspace({ proposals, onProposalsChange }: SelfBuildWorkspaceProps) {
  const [gap, setGap] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handlePropose(e: FormEvent) {
    e.preventDefault();
    if (gap.trim().length < 6 || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ proposal: SelfBuildProposal }>('/api/self-build/propose', {
        method: 'POST',
        body: JSON.stringify({ gapIdentified: gap.trim() }),
      });
      setGap('');
      onProposalsChange([res.proposal, ...proposals]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Proposal generation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function updateStatus(id: string, status: SelfBuildProposal['status']) {
    setError('');
    try {
      const res = await apiFetch<{ proposal: SelfBuildProposal }>(`/api/self-build/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      onProposalsChange(proposals.map((p) => (p.id === id ? res.proposal : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update proposal.');
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6 pb-8 sm:px-8">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-lab">
            Self-Build Proposals
          </h1>
          <p className="mt-1 text-sm text-lab-subtle">
            Extend RARE through controlled, auditable proposals on isolated draft branches. Production code is never modified silently.
          </p>
        </div>

        <form onSubmit={handlePropose} className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={gap}
            onChange={(e) => setGap(e.target.value)}
            placeholder="Describe a capability gap (e.g., Add CSV-to-Markdown table converter inside Documents)"
            className="h-11 flex-1 rounded-xl border border-lab-strong bg-lab-surface px-4 text-sm outline-none focus-accent"
          />
          <button
            type="submit"
            disabled={busy || gap.trim().length < 6}
            className="h-11 shrink-0 rounded-xl bg-accent px-5 text-sm font-semibold disabled:opacity-50 whitespace-nowrap"
          >
            {busy ? 'Drafting...' : 'Draft proposal'}
          </button>
        </form>

        {error && (
          <p className="text-sm text-red-700 dark:text-red-400" role="alert">
            {error}
          </p>
        )}

        {proposals.length === 0 ? (
          <div className="rounded-xl border border-lab bg-lab-surface p-10 text-center text-sm text-neutral-500 dark:text-neutral-400">
            No isolated branch proposals yet. Describe a capability gap above to create a reviewable draft.
          </div>
        ) : (
          <div className="space-y-4">
            {proposals.map((p) => (
              <article
                key={p.id}
                className="rounded-xl border border-lab bg-lab-surface p-5 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-lab">
                      {p.title}
                    </h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-lab-subtle">
                      <span className={`font-medium ${statusTextClass(p.status)}`}>
                        {statusLabel(p.status)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{p.branchName}</span>
                      <span aria-hidden="true">·</span>
                      <span>Risk: {p.riskLevel}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{formatRelativeTime(p.updatedAt)}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {p.status === 'draft' && (
                      <button
                        type="button"
                        onClick={() => void updateStatus(p.id, 'reviewed')}
                        className="h-8 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-medium text-lab hover-lab"
                      >
                        Mark reviewed
                      </button>
                    )}
                    {(p.status === 'draft' || p.status === 'reviewed') && (
                      <button
                        type="button"
                        onClick={() => void updateStatus(p.id, 'approved')}
                        className="h-8 rounded-lg bg-accent px-3 text-xs font-semibold"
                      >
                        Approve for branch
                      </button>
                    )}
                    {p.status === 'approved' && (
                      <button
                        type="button"
                        onClick={() => void updateStatus(p.id, 'rolled_back')}
                        className="h-8 rounded-lg border border-lab-strong bg-lab-muted px-3 text-xs font-medium text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
                      >
                        Rollback
                      </button>
                    )}
                    {p.status !== 'rejected' && p.status !== 'rolled_back' && (
                      <button
                        type="button"
                        onClick={() => void updateStatus(p.id, 'rejected')}
                        className="h-8 rounded-lg px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 dark:text-red-400"
                      >
                        Reject
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-sm leading-relaxed text-lab-muted">
                  {p.proposedDesign}
                </p>

                {p.filesTouched.length > 0 && (
                  <p className="text-xs text-lab-subtle font-mono">
                    Files: {p.filesTouched.join(', ')}
                  </p>
                )}

                {p.diffPreview && (
                  <pre className="overflow-x-auto rounded-lg border border-lab bg-neutral-950 p-4 font-mono text-xs leading-relaxed text-neutral-100">
                    {p.diffPreview}
                  </pre>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
