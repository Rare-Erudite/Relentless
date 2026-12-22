import crypto from 'node:crypto';
import type { MemoryCategory, MemoryEntry, MissionRun } from '../src/types.ts';
import { redactSecrets } from './security.ts';
import { loadStore, persistStore } from './store.ts';

function ensureMemories(store: ReturnType<typeof loadStore>): Record<string, MemoryEntry> {
  if (!store.memories) store.memories = {};
  return store.memories;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

export function upsertMemory(params: {
  ownerId: string;
  category: MemoryCategory;
  key: string;
  title: string;
  content: string;
  tags?: string[];
  source: string;
  confidence?: number;
  uncertainty?: string;
  projectId?: string;
  missionId?: string;
}): { entry: MemoryEntry; deduplicated: boolean } {
  const store = loadStore();
  const memories = ensureMemories(store);
  const now = new Date().toISOString();
  const normalizedKey = params.key.trim().toLowerCase().replace(/\s+/g, '_').slice(0, 80);
  const safeContent = redactSecrets(params.content.trim()).slice(0, 8000);
  const safeTitle = redactSecrets(params.title.trim()).slice(0, 140);
  const confidence = Math.max(0.05, Math.min(1, params.confidence ?? 0.85));
  const tags = Array.from(
    new Set((params.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean))
  ).slice(0, 12);

  // Deduplicate by ownerId + category + key (or exact normalized title)
  const existing = Object.values(memories).find(
    (m) =>
      m.ownerId === params.ownerId &&
      m.category === params.category &&
      (m.key === normalizedKey || m.title.toLowerCase() === safeTitle.toLowerCase())
  );

  if (existing) {
    existing.title = safeTitle;
    existing.content = safeContent;
    existing.tags = Array.from(new Set([...existing.tags, ...tags])).slice(0, 12);
    existing.source = params.source;
    existing.confidence = Math.max(existing.confidence, confidence);
    if (params.uncertainty !== undefined) {
      existing.uncertainty = params.uncertainty.trim() || undefined;
    }
    if (params.projectId) existing.projectId = params.projectId;
    if (params.missionId) existing.missionId = params.missionId;
    existing.updatedAt = now;
    persistStore();
    return { entry: existing, deduplicated: true };
  }

  const entry: MemoryEntry = {
    id: `mem-${crypto.randomUUID().slice(0, 10)}`,
    ownerId: params.ownerId,
    category: params.category,
    key: normalizedKey || `mem_${crypto.randomUUID().slice(0, 6)}`,
    title: safeTitle,
    content: safeContent,
    tags,
    source: params.source,
    confidence,
    uncertainty: params.uncertainty?.trim() || undefined,
    projectId: params.projectId,
    missionId: params.missionId,
    createdAt: now,
    updatedAt: now,
  };
  memories[entry.id] = entry;
  persistStore();
  return { entry, deduplicated: false };
}

export function listMemoriesForOwner(ownerId: string, category?: MemoryCategory): MemoryEntry[] {
  const store = loadStore();
  const memories = ensureMemories(store);
  return Object.values(memories)
    .filter((m) => m.ownerId === ownerId && (!category || m.category === category))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deleteMemoryForOwner(ownerId: string, memoryId: string): boolean {
  const store = loadStore();
  const memories = ensureMemories(store);
  const existing = memories[memoryId];
  if (!existing || existing.ownerId !== ownerId) return false;
  delete memories[memoryId];
  persistStore();
  return true;
}

export function retrieveRelevantContext(
  ownerId: string,
  objective: string,
  options?: {
    limit?: number;
    projectId?: string;
    includeCategories?: MemoryCategory[];
  }
): {
  entries: MemoryEntry[];
  formattedContext: string;
} {
  const store = loadStore();
  const memories = ensureMemories(store);
  const limit = options?.limit ?? 8;
  const objTokens = new Set(tokenize(objective));

  const userPrefs = store.users[ownerId]?.profile.preferences;
  const candidates = Object.values(memories).filter((m) => {
    if (m.ownerId !== ownerId) return false;
    if (options?.includeCategories && !options.includeCategories.includes(m.category)) return false;
    return true;
  });

  const scored = candidates
    .map((entry) => {
      const entryTokens = tokenize(`${entry.title} ${entry.content} ${entry.tags.join(' ')} ${entry.key}`);
      let overlap = 0;
      for (const tok of entryTokens) {
        if (objTokens.has(tok)) overlap += 1;
      }
      const categoryBoost =
        entry.category === 'user_memory'
          ? 2.2
          : entry.category === 'project_memory' && options?.projectId && entry.projectId === options.projectId
            ? 3.0
            : entry.category === 'project_memory'
              ? 1.5
              : entry.category === 'technical_knowledge'
                ? 1.2
                : 0.8;
      const ageHours = Math.max(0, (Date.now() - new Date(entry.updatedAt).getTime()) / 3_600_000);
      const recencyBoost = 1 / (1 + ageHours / 48);
      const score = overlap * 2.5 + categoryBoost * entry.confidence + recencyBoost;
      return { entry, score, overlap };
    })
    .filter((item) => item.overlap > 0 || item.entry.category === 'user_memory' || item.entry.category === 'project_memory')
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.entry);

  const lines: string[] = [];
  if (userPrefs) {
    lines.push(
      `[user_profile] Assistant="${userPrefs.assistantName || 'Rare'}", PreferredUser="${userPrefs.preferredUserName || 'unset'}", Theme="${userPrefs.theme}/${userPrefs.accentColor}"`
    );
  }
  for (const m of scored) {
    lines.push(
      `[${m.category}] ${m.title}: ${m.content} (confidence=${m.confidence.toFixed(2)}, source=${m.source}${m.uncertainty ? `, uncertainty=${m.uncertainty}` : ''})`
    );
  }

  return {
    entries: scored,
    formattedContext: lines.join('\n'),
  };
}

export function extractAndRecordMissionMemories(mission: MissionRun): string[] {
  const createdIds: string[] = [];

  // 1. Execution history memory for future recall & avoidance of repeated mistakes
  const outcomeSummary = [
    `Objective: ${mission.objective}`,
    `Status: ${mission.status} (${mission.nodes.filter((n) => n.status === 'succeeded').length}/${mission.nodes.length} nodes succeeded).`,
    mission.qaReport ? `QA: ${mission.qaReport.passedChecks}/${mission.qaReport.totalChecks} checks passed.` : '',
    mission.linkedArtifacts.length > 0
      ? `Produced artifacts: ${mission.linkedArtifacts.map((a) => `${a.kind}:${a.title}`).join(', ')}.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  const execRes = upsertMemory({
    ownerId: mission.ownerId,
    category: 'execution_history',
    key: `mission_${mission.id}`,
    title: `Mission: ${mission.objective.slice(0, 64)}`,
    content: outcomeSummary,
    tags: ['mission', mission.complexity, mission.status],
    source: `orchestrator:${mission.id}`,
    confidence: mission.status === 'succeeded' ? 0.95 : 0.72,
    uncertainty: mission.qaReport?.issues?.length ? mission.qaReport.issues.join('; ') : undefined,
    missionId: mission.id,
  });
  createdIds.push(execRes.entry.id);

  // 2. Capture any detected user preference directives from the objective
  const prefSignals = mission.objective.match(
    /(?:always use|prefer|remember that|my stack is|format outputs as|use timezone)\s+([^.;\n]{4,120})/i
  );
  if (prefSignals?.[1]) {
    const userMem = upsertMemory({
      ownerId: mission.ownerId,
      category: 'user_memory',
      key: `pref_${prefSignals[1].toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 48)}`,
      title: `Preference: ${prefSignals[1].slice(0, 48)}`,
      content: prefSignals[1].trim(),
      tags: ['preference', 'user'],
      source: `mission:${mission.id}`,
      confidence: 0.9,
      missionId: mission.id,
    });
    createdIds.push(userMem.entry.id);
  }

  // 3. Record technical or research insights discovered by agents
  for (const node of mission.nodes) {
    if (node.status === 'succeeded' && node.outputSummary && ['research', 'project_code', 'self_build'].includes(node.toolType)) {
      const cat: MemoryCategory = node.toolType === 'research' ? 'technical_knowledge' : 'project_memory';
      const res = upsertMemory({
        ownerId: mission.ownerId,
        category: cat,
        key: `${node.toolType}_${node.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 44)}`,
        title: `${node.agentName}: ${node.title.slice(0, 64)}`,
        content: node.outputSummary.slice(0, 800),
        tags: [node.department, node.toolType],
        source: `agent:${node.agentId}`,
        confidence: node.qaVerdict?.passed ? 0.92 : 0.78,
        missionId: mission.id,
      });
      createdIds.push(res.entry.id);
    }
  }

  return Array.from(new Set(createdIds));
}
