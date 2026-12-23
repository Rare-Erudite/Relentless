import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Express } from 'express';
import { checkModelHealth, listModels, resetModelCooldown } from './modelGateway.ts';
import { listPluginsForOwner } from './plugins.ts';
import { getSpeechProfile } from './speechLearning.ts';
import { loadStore } from './store.ts';
import { redactSecrets } from './security.ts';

const execFileAsync = promisify(execFile);
const WORKSPACE_ROOT = process.cwd();

export interface DiscoveredInterface {
  name: string;
  file: string;
  kind: 'workspace' | 'modal_or_overlay' | 'component' | 'server_module';
  description: string;
}

export interface DiagnosticIssue {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  category: 'model_health' | 'model_quota' | 'task_failure' | 'self_build' | 'type_error' | 'config';
  title: string;
  detail: string;
  targetId?: string;
  autoRepairable: boolean;
  recommendedAction: string;
  detectedAt: string;
}

export interface SelfAwarenessSnapshot {
  generatedAt: string;
  appRoot: string;
  workspaces: DiscoveredInterface[];
  otherComponents: DiscoveredInterface[];
  serverModules: DiscoveredInterface[];
  routeCount: number;
  routesSample: string[];
  models: {
    total: number;
    configuredFreeChat: number;
    healthy: string[];
    degraded: Array<{ id: string; health: string; reason?: string }>;
    paidLockedOff: number;
  };
  plugins: {
    totalCatalog: number;
    connectedCount: number;
    connectedIds: string[];
  };
  userDataSummary: {
    projects: number;
    publishedProjects: number;
    documents: number;
    memories: number;
    activeMissions: number;
    selfBuildProposals: number;
    speechCorrectionsLearned: number;
    customVocabTerms: number;
  };
  packagingCapabilities: {
    instantWebPublish: boolean;
    androidApkProjectZip: boolean;
    windowsExeProjectZip: boolean;
    localAndroidSdk: boolean;
    localElectronBuilder: boolean;
    honestNote: string;
  };
  issues: DiagnosticIssue[];
}

interface RecentErrorEvent {
  source: string;
  message: string;
  timestamp: string;
}

const recentErrors: RecentErrorEvent[] = [];
const MAX_RECENT_ERRORS = 40;

export function recordRuntimeError(source: string, err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  recentErrors.unshift({
    source,
    message: redactSecrets(raw).slice(0, 320),
    timestamp: new Date().toISOString(),
  });
  if (recentErrors.length > MAX_RECENT_ERRORS) {
    recentErrors.length = MAX_RECENT_ERRORS;
  }
}

export function getRecentRuntimeErrors(): RecentErrorEvent[] {
  return [...recentErrors];
}

export function clearRuntimeErrors(): void {
  recentErrors.length = 0;
}

let cachedScan: {
  at: number;
  workspaces: DiscoveredInterface[];
  otherComponents: DiscoveredInterface[];
  serverModules: DiscoveredInterface[];
} | null = null;
const SCAN_TTL_MS = 15_000;

export function invalidateSelfAwarenessCache(): void {
  cachedScan = null;
}

function summarizeComponentPurpose(relPath: string): string {
  try {
    const abs = path.resolve(WORKSPACE_ROOT, relPath);
    if (!fs.existsSync(abs)) return '';
    const src = fs.readFileSync(abs, 'utf8').slice(0, 4000);
    const headingMatch = src.match(/<h1[^>]*>([\s\S]{1,80}?)<\/h1>/);
    if (headingMatch) {
      return headingMatch[1]
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&ldquo;|&rdquo;/g, '"')
        .replace(/\s+/g, ' ')
        .trim();
    }
    const exportMatch = src.match(/export\s+(?:async\s+)?function\s+(\w+)/);
    if (exportMatch) return exportMatch[1];
  } catch {
    // ignore read error
  }
  return '';
}

function scanInterfacesDynamically() {
  if (cachedScan && Date.now() - cachedScan.at < SCAN_TTL_MS) {
    return cachedScan;
  }
  const workspaces: DiscoveredInterface[] = [];
  const otherComponents: DiscoveredInterface[] = [];
  const serverModules: DiscoveredInterface[] = [];

  const compDir = path.resolve(WORKSPACE_ROOT, 'src/components');
  if (fs.existsSync(compDir)) {
    const entries = fs.readdirSync(compDir).filter((f) => f.endsWith('.tsx')).sort();
    for (const file of entries) {
      const rel = `src/components/${file}`;
      const base = file.replace(/\.tsx$/, '');
      const purpose = summarizeComponentPurpose(rel);
      if (base.endsWith('Workspace')) {
        workspaces.push({
          name: base.replace(/Workspace$/, ''),
          file: rel,
          kind: 'workspace',
          description: purpose || `${base.replace(/Workspace$/, '')} interface`,
        });
      } else {
        otherComponents.push({
          name: base,
          file: rel,
          kind: /Modal|Overlay|Drawer/i.test(base) ? 'modal_or_overlay' : 'component',
          description: purpose || `${base} component`,
        });
      }
    }
  }

  const serverDir = path.resolve(WORKSPACE_ROOT, 'server');
  if (fs.existsSync(serverDir)) {
    const entries = fs.readdirSync(serverDir).filter((f) => f.endsWith('.ts')).sort();
    for (const file of entries) {
      const rel = `server/${file}`;
      serverModules.push({
        name: file.replace(/\.ts$/, ''),
        file: rel,
        kind: 'server_module',
        description: summarizeComponentPurpose(rel) || file,
      });
    }
  }

  cachedScan = {
    at: Date.now(),
    workspaces,
    otherComponents,
    serverModules,
  };
  return cachedScan;
}

function extractExpressRoutes(app?: Express): string[] {
  if (!app) return [];
  const out = new Set<string>();
  const appAny = app as unknown as {
    _router?: { stack?: Array<Record<string, unknown>> };
    router?: { stack?: Array<Record<string, unknown>> };
  };
  const stack = appAny._router?.stack ?? appAny.router?.stack;
  if (!Array.isArray(stack)) return [];
  for (const layer of stack) {
    const route = layer.route as { path?: string; methods?: Record<string, boolean> } | undefined;
    if (route?.path && route.methods) {
      const methods = Object.keys(route.methods)
        .filter((m) => route.methods?.[m])
        .map((m) => m.toUpperCase());
      for (const method of methods) {
        out.add(`${method} ${route.path}`);
      }
    }
  }
  return Array.from(out).sort();
}

export function detectHealthIssues(ownerId?: string): DiagnosticIssue[] {
  const issues: DiagnosticIssue[] = [];
  const now = new Date().toISOString();
  const models = listModels();

  for (const m of models) {
    if (m.costTier === 'paid' || !m.enabledByPolicy) continue;
    if (m.modality !== 'chat') continue;
    if (!m.configured && m.endpointType === 'official_sdk') {
      issues.push({
        id: `cfg-${m.id}`,
        severity: 'critical',
        category: 'config',
        title: `${m.label} is missing its server credential`,
        detail: `Required env key (${m.envKeyHint || 'GEMINI_API_KEY'}) is not set.`,
        targetId: m.id,
        autoRepairable: false,
        recommendedAction: 'Set the missing API key in Settings > Secrets.',
        detectedAt: now,
      });
      continue;
    }
    if (m.configured && m.circuitBreakerState === 'open') {
      issues.push({
        id: `cb-${m.id}`,
        severity: 'warning',
        category: 'model_health',
        title: `${m.label} circuit breaker is open`,
        detail: `${m.consecutiveFailures} consecutive failure(s) paused this model from routing.`,
        targetId: m.id,
        autoRepairable: true,
        recommendedAction: 'Reset cooldown and run a live health probe.',
        detectedAt: now,
      });
    } else if (m.configured && m.health === 'limit_reached') {
      issues.push({
        id: `quota-${m.id}`,
        severity: 'warning',
        category: 'model_quota',
        title: `${m.label} is in rate-limit cooldown`,
        detail: m.cooldownReason || 'Temporarily rate limited by upstream provider.',
        targetId: m.id,
        autoRepairable: true,
        recommendedAction: 'Clear transient cooldown or wait for upstream quota window reset.',
        detectedAt: now,
      });
    } else if (m.configured && m.health === 'degraded') {
      issues.push({
        id: `deg-${m.id}`,
        severity: 'info',
        category: 'model_health',
        title: `${m.label} experienced a recent error`,
        detail: `${m.consecutiveFailures} recent failure(s). Automatic failover remains active.`,
        targetId: m.id,
        autoRepairable: true,
        recommendedAction: 'Run a live health check on this model.',
        detectedAt: now,
      });
    }
  }

  const store = loadStore();
  if (ownerId) {
    const failedTasks = Object.values(store.tasks).filter(
      (t) => t.ownerId === ownerId && t.status === 'failed'
    );
    for (const t of failedTasks.slice(0, 3)) {
      issues.push({
        id: `task-${t.id}`,
        severity: 'warning',
        category: 'task_failure',
        title: `Task failed: ${t.objective.slice(0, 60)}`,
        detail: t.error || 'Execution stopped with an error.',
        targetId: t.id,
        autoRepairable: false,
        recommendedAction: 'Inspect task steps or re-run with updated instructions.',
        detectedAt: t.updatedAt || now,
      });
    }

    const stuckTasks = Object.values(store.tasks).filter((t) => {
      if (t.ownerId !== ownerId || t.status !== 'running') return false;
      const ageMs = Date.now() - Date.parse(t.updatedAt || t.createdAt);
      return Number.isFinite(ageMs) && ageMs > 10 * 60 * 1000;
    });
    for (const t of stuckTasks.slice(0, 3)) {
      issues.push({
        id: `stuck-${t.id}`,
        severity: 'warning',
        category: 'task_failure',
        title: `Stalled task detected: ${t.objective.slice(0, 60)}`,
        detail: 'Task has been in running state for more than 10 minutes without progress.',
        targetId: t.id,
        autoRepairable: true,
        recommendedAction: 'Reset task status to paused so it can be safely resumed.',
        detectedAt: now,
      });
    }
  }

  for (const [idx, errEvt] of recentErrors.slice(0, 6).entries()) {
    issues.push({
      id: `rt-${idx}-${errEvt.source}`,
      severity: /transcribe|api_error|auth|500|502/i.test(errEvt.source) ? 'critical' : 'warning',
      category: 'config',
      title: `Recent error in ${errEvt.source}`,
      detail: errEvt.message,
      targetId: errEvt.source,
      autoRepairable: false,
      recommendedAction: 'Review this error and draft a Self-Build repair proposal if it persists.',
      detectedAt: errEvt.timestamp,
    });
  }

  return issues;
}

export function buildSelfAwarenessSnapshot(ownerId: string, app?: Express): SelfAwarenessSnapshot {
  const scan = scanInterfacesDynamically();
  const routes = extractExpressRoutes(app);
  const models = listModels();
  const freeChat = models.filter((m) => m.modality === 'chat' && m.costTier === 'free' && m.enabledByPolicy && m.configured);
  const healthy = freeChat.filter((m) => m.health === 'healthy').map((m) => m.id);
  const degraded = freeChat
    .filter((m) => m.health === 'degraded' || m.health === 'limit_reached' || m.health === 'unavailable')
    .map((m) => ({
      id: m.id,
      health: m.health,
      reason: m.cooldownReason,
    }));

  const plugins = listPluginsForOwner(ownerId);
  const connectedPlugins = plugins.filter((p) => p.connected);
  const store = loadStore();
  const userProjects = Object.values(store.projects).filter((p) => p.ownerId === ownerId);
  const publishedProjects = userProjects.filter((p) => Boolean(p.publishedSlug));
  const userDocs = Object.values(store.documents).filter((d) => d.ownerId === ownerId);
  const userMemories = Object.values(store.memories).filter((m) => m.ownerId === ownerId);
  const activeMissions = Object.values(store.missions).filter(
    (m) => m.ownerId === ownerId && (m.status === 'running' || m.status === 'planning')
  );
  const proposals = Object.values(store.proposals).filter((p) => p.ownerId === ownerId);
  const speech = getSpeechProfile(ownerId);

  return {
    generatedAt: new Date().toISOString(),
    appRoot: path.basename(WORKSPACE_ROOT),
    workspaces: scan.workspaces,
    otherComponents: scan.otherComponents,
    serverModules: scan.serverModules,
    routeCount: routes.length,
    routesSample: routes.slice(0, 60),
    models: {
      total: models.length,
      configuredFreeChat: freeChat.length,
      healthy,
      degraded,
      paidLockedOff: models.filter((m) => m.costTier === 'paid').length,
    },
    plugins: {
      totalCatalog: plugins.length,
      connectedCount: connectedPlugins.length,
      connectedIds: connectedPlugins.map((p) => p.id),
    },
    userDataSummary: {
      projects: userProjects.length,
      publishedProjects: publishedProjects.length,
      documents: userDocs.length,
      memories: userMemories.length,
      activeMissions: activeMissions.length,
      selfBuildProposals: proposals.length,
      speechCorrectionsLearned: speech.corrections.length,
      customVocabTerms: speech.customVocabulary.length,
    },
    packagingCapabilities: {
      instantWebPublish: true,
      androidApkProjectZip: true,
      windowsExeProjectZip: true,
      localAndroidSdk: false,
      localElectronBuilder: false,
      honestNote:
        'Web apps publish live immediately on Rare (/published/:slug/) without needing Vercel or GitHub. Android (.apk) and Windows (.exe) export as complete buildable projects with automated GitHub Actions build workflows because this server environment does not ship Android SDK or Wine/Electron Builder locally.',
    },
    issues: detectHealthIssues(ownerId),
  };
}

export function searchInternalKnowledge(ownerId: string, query: string): string {
  const q = query.toLowerCase().trim();
  if (!q) return '';
  const tokens = q.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  if (tokens.length === 0) return '';

  const store = loadStore();
  const hits: string[] = [];

  // Search plugins catalog
  const plugins = listPluginsForOwner(ownerId);
  const pluginHits = plugins.filter((p) => {
    const hay = `${p.id} ${p.name} ${p.category} ${p.description}`.toLowerCase();
    return tokens.some((t) => hay.includes(t));
  });
  if (pluginHits.length > 0) {
    hits.push(
      `Matching Plugins & Connectors (${pluginHits.length}): ${pluginHits
        .slice(0, 6)
        .map((p) => `${p.name} (${p.connected ? 'connected' : 'available'})`)
        .join(', ')}`
    );
  }

  // Search user documents
  const docHits = Object.values(store.documents).filter((d) => {
    if (d.ownerId !== ownerId) return false;
    const hay = `${d.title} ${d.contentText.slice(0, 1500)}`.toLowerCase();
    return tokens.some((t) => hay.includes(t));
  });
  if (docHits.length > 0) {
    hits.push(
      `Matching User Documents (${docHits.length}): ${docHits
        .slice(0, 4)
        .map((d) => `"${d.title}"`)
        .join(', ')}`
    );
  }

  // Search user projects
  const projHits = Object.values(store.projects).filter((p) => {
    if (p.ownerId !== ownerId) return false;
    const hay = `${p.name} ${p.description} ${p.stack}`.toLowerCase();
    return tokens.some((t) => hay.includes(t));
  });
  if (projHits.length > 0) {
    hits.push(
      `Matching User Projects (${projHits.length}): ${projHits
        .slice(0, 4)
        .map((p) => `"${p.name}"${p.publishedUrl ? ` (live at ${p.publishedUrl})` : ''}`)
        .join(', ')}`
    );
  }

  // Search persistent memories
  const memHits = Object.values(store.memories).filter((m) => {
    if (m.ownerId !== ownerId) return false;
    const hay = `${m.title} ${m.content}`.toLowerCase();
    return tokens.some((t) => hay.includes(t));
  });
  if (memHits.length > 0) {
    hits.push(
      `Matching Memories (${memHits.length}): ${memHits
        .slice(0, 3)
        .map((m) => `"${m.title}": ${m.content.slice(0, 140)}`)
        .join(' | ')}`
    );
  }

  return hits.join('\n');
}

export function buildSelfAwarenessPrompt(ownerId: string, userMessage: string, app?: Express): string {
  const snap = buildSelfAwarenessSnapshot(ownerId, app);
  const internalHits = searchInternalKnowledge(ownerId, userMessage);
  const workspaceNames = snap.workspaces.map((w) => `${w.name} (${w.description})`).join('; ');
  const degradedSummary =
    snap.models.degraded.length > 0
      ? snap.models.degraded.map((d) => `${d.id}=${d.health}${d.reason ? ` (${d.reason})` : ''}`).join(', ')
      : 'none';
  const issueSummary =
    snap.issues.length > 0
      ? snap.issues.slice(0, 5).map((i) => `[${i.severity}] ${i.title}`).join('; ')
      : 'all healthy';

  const lines = [
    `LIVE SELF-AWARENESS (dynamically introspected from your real running codebase — never say you lack awareness of your own interfaces or features):`,
    `- Active UI workspaces (${snap.workspaces.length}): ${workspaceNames}.`,
    `- Additional components/overlays: ${snap.otherComponents.map((c) => c.name).join(', ')}.`,
    `- Server modules (${snap.serverModules.length}): ${snap.serverModules.map((s) => s.name).join(', ')}.`,
    `- Live API endpoints: ${snap.routeCount} registered routes.`,
    `- Plugins & Connectors: ${snap.plugins.totalCatalog} in catalog, ${snap.plugins.connectedCount} connected${snap.plugins.connectedIds.length ? ` (${snap.plugins.connectedIds.join(', ')})` : ''}.`,
    `- Models: ${snap.models.configuredFreeChat} free chat models configured. Healthy: ${snap.models.healthy.join(', ') || 'none'}. Degraded/limited: ${degradedSummary}. (${snap.models.paidLockedOff} paid models locked off by policy.)`,
    `- Diagnostics right now: ${issueSummary}.`,
    `- User workspace state: ${snap.userDataSummary.projects} project(s) (${snap.userDataSummary.publishedProjects} published live), ${snap.userDataSummary.documents} doc(s), ${snap.userDataSummary.memories} memory item(s), ${snap.userDataSummary.activeMissions} active mission(s), ${snap.userDataSummary.selfBuildProposals} self-build proposal(s), ${snap.userDataSummary.speechCorrectionsLearned} learned speech fix(es).`,
    `- Built-in app publishing: You CAN publish web apps live directly on Rare at /published/<slug>/ with zero Vercel or GitHub needed. You can also export ready-to-build Android (.apk) and Windows (.exe) packages with automated GitHub Actions build workflows.`,
    `- Intelligent lookup rule: Whenever you are asked about ANY external app, product, tool, company, or concept (even if not integrated into Rare — e.g., via live Google Search grounding when available), search and answer accurately with real information and cite sources. Never reply merely "I am not familiar with X as an integrated tool" when you can search and explain what it is and how it relates to Rare.`,
  ];

  if (internalHits) {
    lines.push(`INTERNAL SEARCH HITS FOR THIS QUERY:\n${internalHits}`);
  }

  return lines.join('\n');
}

export async function runTypeCheckDiagnostic(): Promise<{ ok: boolean; errors: string[] }> {
  try {
    await execFileAsync(process.execPath, [path.resolve(WORKSPACE_ROOT, 'node_modules/typescript/bin/tsc'), '--noEmit'], {
      cwd: WORKSPACE_ROOT,
      timeout: 45_000,
    });
    return { ok: true, errors: [] };
  } catch (err) {
    const stdout = (err as { stdout?: string; stderr?: string }).stdout || '';
    const stderr = (err as { stderr?: string }).stderr || '';
    const combined = `${stdout}\n${stderr}`.trim();
    const lines = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('npm'))
      .slice(0, 20);
    return { ok: false, errors: lines.length > 0 ? lines : [redactSecrets(combined).slice(0, 400)] };
  }
}

export async function autoRepairRuntimeIssues(ownerId: string, issueId?: string): Promise<{
  repaired: Array<{ id: string; action: string; outcome: string }>;
  remaining: DiagnosticIssue[];
  needsCodeRepair: DiagnosticIssue[];
}> {
  const issues = detectHealthIssues(ownerId).filter((i) => !issueId || i.id === issueId);
  const repaired: Array<{ id: string; action: string; outcome: string }> = [];
  const needsCodeRepair: DiagnosticIssue[] = [];
  const store = loadStore();
  let storeDirty = false;

  for (const issue of issues) {
    if ((issue.category === 'model_health' || issue.category === 'model_quota') && issue.targetId) {
      resetModelCooldown(issue.targetId);
      try {
        const checked = await checkModelHealth(issue.targetId);
        repaired.push({
          id: issue.id,
          action: `Cleared cooldown & probed ${issue.targetId}`,
          outcome: `Status is now "${checked.health}" (${checked.lastLatencyMs ?? 0}ms).`,
        });
      } catch (err) {
        repaired.push({
          id: issue.id,
          action: `Cleared cooldown for ${issue.targetId}`,
          outcome: `Health probe failed: ${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 120)}`,
        });
        needsCodeRepair.push(issue);
      }
    } else if (issue.id.startsWith('stuck-') && issue.targetId) {
      const task = store.tasks[issue.targetId];
      if (task && task.ownerId === ownerId && task.status === 'running') {
        task.status = 'paused';
        task.updatedAt = new Date().toISOString();
        task.error = 'Auto-paused by Rare self-diagnostics after stall detection.';
        storeDirty = true;
        repaired.push({
          id: issue.id,
          action: `Paused stalled task ${task.id}`,
          outcome: 'Task safely paused and ready to resume.',
        });
      }
    } else {
      needsCodeRepair.push(issue);
    }
  }

  if (storeDirty) {
    const { persistStore } = await import('./store.ts');
    persistStore();
  }

  return {
    repaired,
    remaining: detectHealthIssues(ownerId),
    needsCodeRepair,
  };
}
