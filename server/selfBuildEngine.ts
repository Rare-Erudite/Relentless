import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SelfBuildProposal } from '../src/types.ts';
import { runInteraction } from './modelGateway.ts';
import { redactSecrets, safeResolveInside } from './security.ts';

const execFileAsync = promisify(execFile);
const REPO_ROOT = process.cwd();
const BRANCH_DIR = path.resolve(REPO_ROOT, 'data', 'self-build-branches');
const BACKUP_DIR = path.resolve(REPO_ROOT, 'data', 'self-build-backups');

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', 'data', '.cache', '.aistudio']);
const ALLOWED_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.json', '.css', '.html', '.md']);
const PROTECTED_FILES = new Set(['.env', '.env.local', 'package-lock.json', 'data/rare-store.json']);

export interface CodebaseFileSummary {
  path: string;
  sizeBytes: number;
  lines: number;
  sha256: string;
}

export interface StagedSelfBuildFile {
  path: string;
  action: 'create' | 'modify';
  content: string;
  originalSha256?: string;
}

export interface SelfBuildValidationResult {
  syntaxOk: boolean;
  typecheckOk?: boolean;
  checkedAt: string;
  issues: string[];
  detail: string;
}

function isSafeRepoRelative(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..') || PROTECTED_FILES.has(norm) || norm.startsWith('data/') || norm.startsWith('.env')) {
    return false;
  }
  const firstSeg = norm.split('/')[0];
  if (IGNORED_DIRS.has(firstSeg)) return false;
  const ext = path.extname(norm).toLowerCase();
  return ALLOWED_EXTS.has(ext);
}

export function scanCodebaseFiles(limit = 200): CodebaseFileSummary[] {
  const results: CodebaseFileSummary[] = [];
  function walk(dir: string) {
    if (results.length >= limit) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= limit) return;
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.env')) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(REPO_ROOT, abs).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && isSafeRepoRelative(rel)) {
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 250_000) continue;
          const content = fs.readFileSync(abs, 'utf8');
          results.push({
            path: rel,
            sizeBytes: stat.size,
            lines: content.split('\n').length,
            sha256: crypto.createHash('sha256').update(content).digest('hex').slice(0, 16),
          });
        } catch {
          // skip unreadable
        }
      }
    }
  }
  walk(REPO_ROOT);
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

export function findRelevantFilesForGap(gap: string, maxFiles = 5): Array<{ path: string; content: string; sha256: string }> {
  const all = scanCodebaseFiles(250);
  const tokens = gap
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !['the', 'and', 'for', 'with', 'add', 'make', 'this', 'that', 'into', 'from', 'have', 'want', 'should'].includes(t));

  const scored = all.map((f) => {
    const pLower = f.path.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (pLower.includes(tok)) score += 6;
    }
    if (pLower.includes('types.ts')) score += 2;
    if (pLower === 'server.ts') score += 2;
    if (pLower.includes('sidebar')) score += tokens.some((t) => /nav|sidebar|tab|menu/.test(t)) ? 8 : 0;
    if (pLower.includes('plugin')) score += tokens.some((t) => /plugin|connector|github|vercel|supabase/.test(t)) ? 8 : 0;
    if (pLower.includes('document')) score += tokens.some((t) => /doc|pdf|csv|transcri/.test(t)) ? 8 : 0;
    if (pLower.includes('project')) score += tokens.some((t) => /project|build|deploy|repo/.test(t)) ? 8 : 0;
    if (pLower.includes('android')) score += tokens.some((t) => /android|apk|phone|device|zerotap/.test(t)) ? 8 : 0;
    if (pLower.includes('modelgateway')) score += tokens.some((t) => /model|quota|gemini|helium|hydrogen/.test(t)) ? 8 : 0;
    if (pLower.includes('chatworkspace')) score += tokens.some((t) => /chat|composer|bar|mode|speed/.test(t)) ? 8 : 0;
    if (pLower.includes('selfbuild')) score += tokens.some((t) => /self|upgrade|update|diff|branch/.test(t)) ? 8 : 0;
    return { file: f, score };
  });

  const picked = scored
    .sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path))
    .slice(0, maxFiles)
    .map((s) => s.file);

  const loaded: Array<{ path: string; content: string; sha256: string }> = [];
  for (const item of picked) {
    try {
      const abs = safeResolveInside(REPO_ROOT, item.path);
      if (!abs) continue;
      const raw = fs.readFileSync(abs, 'utf8');
      loaded.push({
        path: item.path,
        content: raw.slice(0, 7000),
        sha256: item.sha256,
      });
    } catch {
      // skip
    }
  }
  return loaded;
}

function buildCompactDiffPreview(original: string, updated: string, filePath: string): string {
  const origLines = original.split('\n');
  const nextLines = updated.split('\n');
  const lines: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];
  let shown = 0;
  const maxLen = Math.max(origLines.length, nextLines.length);
  for (let i = 0; i < maxLen && shown < 48; i += 1) {
    const a = origLines[i];
    const b = nextLines[i];
    if (a !== b) {
      if (a !== undefined) {
        lines.push(`- ${a}`);
        shown += 1;
      }
      if (b !== undefined && shown < 48) {
        lines.push(`+ ${b}`);
        shown += 1;
      }
    }
  }
  if (shown === 0) lines.push('  (no textual delta)');
  return redactSecrets(lines.join('\n'));
}

export function validateStagedFiles(files: StagedSelfBuildFile[]): SelfBuildValidationResult {
  const issues: string[] = [];
  for (const f of files) {
    if (!isSafeRepoRelative(f.path)) {
      issues.push(`Rejected protected or invalid path: ${f.path}`);
      continue;
    }
    if (f.path.endsWith('.json')) {
      try {
        JSON.parse(f.content);
      } catch (e) {
        issues.push(`Invalid JSON in ${f.path}: ${e instanceof Error ? e.message : 'parse error'}`);
      }
    }
    if (/\.(ts|tsx|js|jsx)$/.test(f.path)) {
      const open = (f.content.match(/\{/g) || []).length;
      const close = (f.content.match(/\}/g) || []).length;
      if (Math.abs(open - close) > 0 && f.content.trim().length > 20) {
        issues.push(`Unbalanced braces in ${f.path} (${open} '{' vs ${close} '}').`);
      }
      if (/(sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{20,}|AIzaSy[a-zA-Z0-9_-]{20,})/.test(f.content)) {
        issues.push(`Secret pattern detected in ${f.path}.`);
      }
    }
  }
  return {
    syntaxOk: issues.length === 0,
    checkedAt: new Date().toISOString(),
    issues,
    detail:
      issues.length === 0
        ? `Syntax, JSON, path-safety, and secret scans passed across ${files.length} staged file(s).`
        : issues.join(' | '),
  };
}

export async function generateCodebaseAwareProposal(params: {
  ownerId: string;
  gapIdentified: string;
  preferredModelId?: string;
}): Promise<{
  proposal: SelfBuildProposal;
  stagedFiles: StagedSelfBuildFile[];
  validation: SelfBuildValidationResult;
  modelUsed: string;
  filesInspected: string[];
}> {
  const tree = scanCodebaseFiles(120);
  const relevant = findRelevantFilesForGap(params.gapIdentified, 4);
  const id = `sb-${crypto.randomUUID().slice(0, 8)}`;
  const branchName = `proposal/${id}`;

  const promptContext = [
    `LIVE REPOSITORY FILE TREE (${tree.length} source files):`,
    tree.slice(0, 70).map((f) => `- ${f.path} (${f.lines} lines)`).join('\n'),
    '',
    `RELEVANT SOURCE EXCERPTS (${relevant.length} files read live):`,
    ...relevant.map((r) => `=== ${r.path} (sha:${r.sha256}) ===\n${r.content.slice(0, 3200)}`),
  ].join('\n');

  const result = await runInteraction({
    modelId: params.preferredModelId,
    taskCategory: 'coding',
    systemInstruction: [
      'You are the Self-Build Lead Engineer for RARE.',
      'You have just inspected RARE\'s actual live source files.',
      'Produce an isolated, safe, accurate engineering proposal implementing the requested capability gap.',
      'Reference REAL file paths from the repository tree.',
      'If creating a helper module or small additive file, include its complete, valid source code in stagedFiles.',
      'Never include secrets or modify .env/data files.',
      'Return valid JSON matching the schema.',
    ].join(' '),
    input: `${promptContext}\n\nCAPABILITY GAP / SELF-BUILD REQUEST:\n${params.gapIdentified}`,
    responseFormat: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          proposedDesign: { type: 'string' },
          filesTouched: { type: 'array', items: { type: 'string' } },
          riskLevel: { type: 'string', enum: ['low', 'medium', 'high'] },
          diffPreview: { type: 'string' },
          stagedFiles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                action: { type: 'string', enum: ['create', 'modify'] },
                content: { type: 'string' },
              },
              required: ['path', 'action', 'content'],
            },
          },
        },
        required: ['title', 'proposedDesign', 'filesTouched', 'riskLevel', 'diffPreview'],
      },
    },
  });

  const parsed = JSON.parse(result.interaction.output_text?.trim() || '{}') as {
    title?: string;
    proposedDesign?: string;
    filesTouched?: string[];
    riskLevel?: 'low' | 'medium' | 'high';
    diffPreview?: string;
    stagedFiles?: Array<{ path: string; action: 'create' | 'modify'; content: string }>;
  };

  const stagedFiles: StagedSelfBuildFile[] = (Array.isArray(parsed.stagedFiles) ? parsed.stagedFiles : [])
    .filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string' && isSafeRepoRelative(f.path))
    .slice(0, 6)
    .map((f) => {
      const cleanPath = f.path.replace(/\\/g, '/').replace(/^\/+/, '');
      let originalSha256: string | undefined;
      try {
        const abs = safeResolveInside(REPO_ROOT, cleanPath);
        if (abs && fs.existsSync(abs)) {
          originalSha256 = crypto.createHash('sha256').update(fs.readFileSync(abs, 'utf8')).digest('hex').slice(0, 16);
        }
      } catch {
        // new file
      }
      return { path: cleanPath, action: originalSha256 ? 'modify' : 'create', content: f.content, originalSha256 };
    });

  // Always write staged branch files strictly inside data/self-build-branches/<id>/
  const branchRoot = path.join(BRANCH_DIR, id);
  fs.mkdirSync(branchRoot, { recursive: true });
  const computedDiffs: string[] = [];
  for (const sf of stagedFiles) {
    const dest = safeResolveInside(branchRoot, sf.path);
    if (!dest) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, sf.content, 'utf8');
    if (sf.action === 'modify') {
      try {
        const origAbs = safeResolveInside(REPO_ROOT, sf.path);
        if (origAbs && fs.existsSync(origAbs)) {
          const orig = fs.readFileSync(origAbs, 'utf8');
          computedDiffs.push(buildCompactDiffPreview(orig, sf.content, sf.path));
        }
      } catch {
        // ignore
      }
    } else {
      computedDiffs.push(buildCompactDiffPreview('', sf.content, sf.path));
    }
  }

  const validation = validateStagedFiles(stagedFiles);
  fs.writeFileSync(
    path.join(branchRoot, '_manifest.json'),
    JSON.stringify({ id, branchName, stagedFiles: stagedFiles.map(({ path: p, action, originalSha256 }) => ({ path: p, action, originalSha256 })), validation, filesInspected: relevant.map((r) => r.path) }, null, 2),
    'utf8'
  );

  const now = new Date().toISOString();
  const proposal: SelfBuildProposal = {
    id,
    ownerId: params.ownerId,
    title: parsed.title || 'Codebase-aware capability upgrade',
    gapIdentified: params.gapIdentified,
    branchName,
    proposedDesign: parsed.proposedDesign || 'Isolated branch proposal generated from live repository inspection.',
    filesTouched:
      stagedFiles.length > 0
        ? stagedFiles.map((f) => f.path)
        : Array.isArray(parsed.filesTouched)
        ? parsed.filesTouched.slice(0, 12)
        : relevant.map((r) => r.path),
    riskLevel: parsed.riskLevel || 'medium',
    diffPreview: computedDiffs.length > 0 ? computedDiffs.join('\n\n') : parsed.diffPreview || '',
    status: 'draft',
    reviewNote: `Inspected ${relevant.length} live file(s) (${relevant.map((r) => r.path).join(', ')}). ${validation.detail}`,
    createdAt: now,
    updatedAt: now,
  };

  return {
    proposal,
    stagedFiles,
    validation,
    modelUsed: result.modelUsed,
    filesInspected: relevant.map((r) => r.path),
  };
}

export async function applyStagedProposalWithSafety(proposalId: string): Promise<{
  ok: boolean;
  message: string;
  appliedFiles: string[];
  rolledBack: boolean;
}> {
  const branchRoot = path.join(BRANCH_DIR, proposalId);
  const manifestPath = path.join(branchRoot, '_manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      message: 'No staged file payloads exist for this proposal (it is a design-only draft).',
      appliedFiles: [],
      rolledBack: false,
    };
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    stagedFiles: Array<{ path: string; action: 'create' | 'modify'; originalSha256?: string }>;
  };
  if (!manifest.stagedFiles || manifest.stagedFiles.length === 0) {
    return {
      ok: false,
      message: 'Proposal contains no concrete staged file changes to apply.',
      appliedFiles: [],
      rolledBack: false,
    };
  }

  // Backup originals before touching live tree
  const backupRoot = path.join(BACKUP_DIR, proposalId);
  fs.mkdirSync(backupRoot, { recursive: true });
  const backupLog: Array<{ path: string; existed: boolean }> = [];
  const appliedFiles: string[] = [];

  for (const sf of manifest.stagedFiles) {
    if (!isSafeRepoRelative(sf.path)) continue;
    const livePath = safeResolveInside(REPO_ROOT, sf.path);
    const stagedPath = safeResolveInside(branchRoot, sf.path);
    if (!livePath || !stagedPath || !fs.existsSync(stagedPath)) continue;

    const existed = fs.existsSync(livePath);
    backupLog.push({ path: sf.path, existed });
    if (existed) {
      const bDest = safeResolveInside(backupRoot, sf.path);
      if (bDest) {
        fs.mkdirSync(path.dirname(bDest), { recursive: true });
        fs.copyFileSync(livePath, bDest);
      }
    }
    fs.mkdirSync(path.dirname(livePath), { recursive: true });
    fs.copyFileSync(stagedPath, livePath);
    appliedFiles.push(sf.path);
  }
  fs.writeFileSync(path.join(backupRoot, '_backup.json'), JSON.stringify({ backupLog, appliedAt: new Date().toISOString() }, null, 2), 'utf8');

  // Verify live repository still passes TypeScript check!
  try {
    await execFileAsync('npx', ['tsc', '--noEmit'], { cwd: REPO_ROOT, timeout: 45_000 });
    return {
      ok: true,
      message: `Applied ${appliedFiles.length} file(s) and passed tsc --noEmit cleanly. Backup saved for rollback.`,
      appliedFiles,
      rolledBack: false,
    };
  } catch (err) {
    // Auto-rollback immediately if TypeScript fails
    rollbackProposalSnapshot(proposalId);
    const stderr = err instanceof Error ? err.message.slice(0, 300) : 'Type check failed';
    return {
      ok: false,
      message: `Type check failed after applying staged files — auto-rolled back cleanly. Details: ${stderr}`,
      appliedFiles: [],
      rolledBack: true,
    };
  }
}

export function rollbackProposalSnapshot(proposalId: string): { ok: boolean; restoredFiles: string[]; message: string } {
  const backupRoot = path.join(BACKUP_DIR, proposalId);
  const metaPath = path.join(backupRoot, '_backup.json');
  if (!fs.existsSync(metaPath)) {
    return { ok: false, restoredFiles: [], message: 'No applied snapshot found to roll back for this proposal.' };
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
    backupLog: Array<{ path: string; existed: boolean }>;
  };
  const restored: string[] = [];
  for (const item of meta.backupLog) {
    if (!isSafeRepoRelative(item.path)) continue;
    const livePath = safeResolveInside(REPO_ROOT, item.path);
    if (!livePath) continue;
    if (item.existed) {
      const src = safeResolveInside(backupRoot, item.path);
      if (src && fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(livePath), { recursive: true });
        fs.copyFileSync(src, livePath);
        restored.push(item.path);
      }
    } else if (fs.existsSync(livePath)) {
      fs.unlinkSync(livePath);
      restored.push(`${item.path} (removed)`);
    }
  }
  return {
    ok: true,
    restoredFiles: restored,
    message: `Rolled back ${restored.length} file(s) to their exact pre-apply state.`,
  };
}
