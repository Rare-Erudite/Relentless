import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Modality, type LiveServerMessage } from '@google/genai';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type {
  ChatExecutionPlan,
  ChatMessage,
  ChatPermissionRequest,
  ChatThread,
  CitationSource,
  DocumentItem,
  GapMatrixRow,
  ProjectValidationCheck,
  ResearchReport,
  SelfBuildProposal,
  SoftwareProject,
  UpdateChannel,
  VoiceCloneProfile,
} from './src/types.ts';
import {
  computeInitials,
  destroySession,
  loginAccount,
  registerAccount,
  requireMutationGuard,
  resolveAuth,
} from './server/auth.ts';
import { buildAndroidCompanionZip, buildProjectZip } from './server/androidCompanion.ts';
import {
  buildProjectAndroidApkPackageZip,
  buildProjectWindowsExePackageZip,
} from './server/projectPackager.ts';
import { runLiveMultiSourceSearch } from './server/liveSearch.ts';
import {
  autoRepairRuntimeIssues,
  buildSelfAwarenessPrompt,
  buildSelfAwarenessSnapshot,
  clearRuntimeErrors,
  detectHealthIssues,
  invalidateSelfAwarenessCache,
  recordRuntimeError,
  runTypeCheckDiagnostic,
} from './server/selfAwareness.ts';
import {
  applyStagedProposalWithSafety,
  generateCodebaseAwareProposal,
  rollbackProposalSnapshot,
  scanCodebaseFiles,
} from './server/selfBuildEngine.ts';
import {
  addVocabularyTerm,
  applyLearnedSpeechCorrections,
  buildSpeechPromptContext,
  deleteSpeechCorrection,
  getSpeechProfile,
  learnFromTranscriptEdit,
  recordExplicitCorrection,
  resetSpeechProfile,
  updateSpeechProfileSettings,
} from './server/speechLearning.ts';
import { generateDynamicHomeContext } from './server/homeContext.ts';
import {
  checkModelHealth,
  classifyUpstreamError,
  getLiveAiClient,
  getOrderedSpecialistModels,
  getTaskRoutingMatrix,
  listModels,
  resetModelCooldown,
  runInteraction,
  runStreamingInteraction,
  simulateFailoverTest,
  transcribeAudioBuffer,
} from './server/modelGateway.ts';
import { extractOfficeOrArchiveText } from './server/officeExtract.ts';
import {
  createDurableTask,
  executeNextTaskStep,
  transitionTaskStatus,
} from './server/orchestrator.ts';
import { generateDocumentPdf } from './server/pdfExport.ts';
import {
  detectPluginIntent,
  disconnectPlugin,
  executePluginAction,
  hasPersistentPluginKey,
  isSensitiveTaskText,
  listPluginsForOwner,
  setPluginConnection,
  verifyPluginCredential,
} from './server/plugins.ts';
import { buildSlidesFromText, generatePptxBuffer } from './server/pptxExport.ts';
import { generateFreeRasterImage, generateStudioArtifact, readAnyPublicUrl, sanitizeSvgMarkup } from './server/studioService.ts';
import { executeIntegratedRequest } from './server/taskRouter.ts';
import { getUpdateStatus } from './server/updates.ts';
import {
  createRateLimiter,
  extractSafeDomain,
  sha256Hex,
  stripHtmlToText,
  validateExternalUrl,
} from './server/security.ts';
import {
  appendAudit,
  getDeviceStateForUser,
  loadStore,
  persistStore,
  PLATFORM_INTEGRATION_CATALOGUE,
  readBinaryDocument,
  saveBinaryDocument,
} from './server/store.ts';
import { listAllAgents } from './server/agentRegistry.ts';
import {
  cancelMission,
  createMission,
  pauseMission,
  recoverInterruptedMissionsOnBoot,
  redirectMission,
  resolveMissionApproval,
  resumeMission,
  runMissionToCompletion,
} from './server/autonomousOrchestrator.ts';
import { deleteMemoryForOwner, listMemoriesForOwner, upsertMemory } from './server/memoryEngine.ts';
import { runAutonomousOsVerificationSuite } from './server/verificationSuite.ts';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

// Security headers suitable for AI Studio iframe preview
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const apiLimiter = createRateLimiter(120, 60_000);
const aiLimiter = createRateLimiter(35, 60_000);

app.use('/api', apiLimiter, resolveAuth, requireMutationGuard);

const DOC_TEXT_EXTS = new Set([
  '.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml',
  '.log', '.ini', '.sql', '.sh', '.py', '.js', '.ts', '.tsx', '.jsx',
  '.java', '.kt', '.swift', '.c', '.cpp', '.h', '.cs', '.go', '.rs',
  '.php', '.rb', '.dart', '.lua', '.r', '.css', '.scss', '.svg', '.toml',
]);
const DOC_OFFICE_EXTS = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.rtf', '.odt', '.ods', '.odp', '.epub']);
const DOC_BINARY_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const ok =
      DOC_TEXT_EXTS.has(ext) ||
      DOC_OFFICE_EXTS.has(ext) ||
      DOC_BINARY_EXTS.has(ext) ||
      ext === '.html' ||
      ext === '.htm' ||
      Boolean(file.mimetype && (file.mimetype.startsWith('text/') || file.mimetype.startsWith('image/')));
    if (!ok) {
      cb(new Error(`Unsupported file type "${ext || file.mimetype}". Supported: documents, office files (DOCX/XLSX/PPTX/RTF/ODT/EPUB), PDF, code, text, and images.`));
      return;
    }
    cb(null, true);
  },
});

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedMediaExt = new Set([
      '.mp3', '.wav', '.m4a', '.webm', '.ogg', '.flac', '.aac', '.opus', '.wma', '.amr', '.aiff', '.alac', '.3gp',
      '.mp4', '.mov', '.mkv', '.avi', '.wmv', '.mpeg', '.mpg', '.m4v', '.ogv',
    ]);
    const ext = path.extname(file.originalname).toLowerCase();
    const isMediaMime = Boolean(file.mimetype && (file.mimetype.startsWith('audio/') || file.mimetype.startsWith('video/')));
    if (!allowedMediaExt.has(ext) && !isMediaMime) {
      cb(new Error(`Unsupported media format "${ext || file.mimetype}". Supported: all common audio and video formats up to 200 MB.`));
      return;
    }
    cb(null, true);
  },
});

const voiceSampleUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = Boolean(file.mimetype && file.mimetype.startsWith('audio/')) || /\.(mp3|wav|m4a|webm|ogg|flac|aac|opus)$/i.test(file.originalname);
    if (!ok) {
      cb(new Error('Upload a valid audio voice sample (MP3, WAV, M4A, WebM, OGG).'));
      return;
    }
    cb(null, true);
  },
});

const ALLOWED_VOICES = new Set(['Zephyr', 'Aoede', 'Puck', 'Kore', 'Charon', 'Fenrir']);

function resolveAudioMime(file: Express.Multer.File): string {
  const ext = path.extname(file.originalname).toLowerCase();
  const map: Record<string, string> = {
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.webm': 'audio/webm',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.flac': 'audio/flac',
    '.aac': 'audio/aac',
    '.wma': 'audio/x-ms-wma',
    '.amr': 'audio/amr',
    '.3gp': 'audio/3gpp',
  };
  if (file.mimetype && (file.mimetype.startsWith('audio/') || file.mimetype.startsWith('video/'))) {
    return file.mimetype.split(';')[0];
  }
  return map[ext] || 'audio/webm';
}

// ---------------------------------------------------------------------------
// Auth & Profile
// ---------------------------------------------------------------------------
app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.auth!.user, isGuest: req.auth!.isGuest });
});

app.post('/api/auth/register', (req, res) => {
  const parsed = z
    .object({
      email: z.string().email(),
      password: z.string().min(8, 'Password must be at least 8 characters.'),
      displayName: z.string().min(2).max(60),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
    return;
  }
  const result = registerAccount(req, res, parsed.data.email, parsed.data.password, parsed.data.displayName);
  if (!result.ok) {
    res.status(409).json({ error: result.error });
    return;
  }
  res.status(201).json({ user: result.user, token: result.token, isGuest: false });
});

app.post('/api/auth/login', (req, res) => {
  const parsed = z
    .object({
      email: z.string().email(),
      password: z.string().min(1),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }
  const result = loginAccount(req, res, parsed.data.email, parsed.data.password);
  if (!result.ok) {
    res.status(401).json({ error: result.error });
    return;
  }
  res.json({ user: result.user, token: result.token, isGuest: false });
});

app.post('/api/auth/logout', (req, res) => {
  const ownerId = req.auth!.ownerId;
  destroySession(req, res);
  appendAudit({
    ownerId,
    action: 'account.logout',
    actor: ownerId,
    outcome: 'succeeded',
    detail: 'Ended session and reverted to guest state.',
  });
  res.json({ ok: true });
});

app.patch('/api/profile/preferences', (req, res) => {
  const parsed = z
    .object({
      displayName: z.string().min(2).max(60).optional(),
      assistantName: z.string().trim().min(1).max(32).optional(),
      preferredUserName: z.string().trim().max(40).optional(),
      defaultModelId: z.string().max(64).optional(),
      tapFeedbackEnabled: z.boolean().optional(),
      tapMarkerColor: z.enum(['#1D4ED8', '#0F766E', '#B45309', '#DC2626']).optional(),
      tapMarkerSize: z.enum(['sm', 'md', 'lg']).optional(),
      wakePhraseEnabled: z.boolean().optional(),
      theme: z.enum(['light', 'dark']).optional(),
      accentColor: z.enum(['blue', 'purple', 'red', 'yellow', 'green']).optional(),
      updateChannel: z.enum(['web-stable', 'web-beta']).optional(),
      voiceName: z.enum(['Zephyr', 'Aoede', 'Puck', 'Kore', 'Charon', 'Fenrir']).optional(),
      executionMode: z.enum(['plan', 'work']).optional(),
      permissionMode: z.enum(['ask', 'auto']).optional(),
      speedMode: z.enum(['fast', 'balanced', 'deep']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid preferences payload.' });
    return;
  }
  const store = loadStore();
  const userRec = store.users[req.auth!.ownerId];
  if (!userRec) {
    res.status(404).json({ error: 'Profile not found.' });
    return;
  }
  if (parsed.data.displayName && !userRec.profile.isGuest) {
    userRec.profile.displayName = parsed.data.displayName.trim();
    userRec.profile.initials = computeInitials(userRec.profile.displayName, userRec.profile.email);
  }
  userRec.profile.preferences = {
    ...userRec.profile.preferences,
    ...(parsed.data.assistantName !== undefined ? { assistantName: parsed.data.assistantName } : {}),
    ...(parsed.data.preferredUserName !== undefined ? { preferredUserName: parsed.data.preferredUserName } : {}),
    ...(parsed.data.defaultModelId ? { defaultModelId: parsed.data.defaultModelId } : {}),
    ...(typeof parsed.data.tapFeedbackEnabled === 'boolean' ? { tapFeedbackEnabled: parsed.data.tapFeedbackEnabled } : {}),
    ...(parsed.data.tapMarkerColor ? { tapMarkerColor: parsed.data.tapMarkerColor } : {}),
    ...(parsed.data.tapMarkerSize ? { tapMarkerSize: parsed.data.tapMarkerSize } : {}),
    ...(typeof parsed.data.wakePhraseEnabled === 'boolean' ? { wakePhraseEnabled: parsed.data.wakePhraseEnabled } : {}),
    ...(parsed.data.theme ? { theme: parsed.data.theme } : {}),
    ...(parsed.data.accentColor ? { accentColor: parsed.data.accentColor } : {}),
    ...(parsed.data.updateChannel ? { updateChannel: parsed.data.updateChannel } : {}),
    ...(parsed.data.voiceName ? { voiceName: parsed.data.voiceName } : {}),
    ...(parsed.data.executionMode ? { executionMode: parsed.data.executionMode } : {}),
    ...(parsed.data.permissionMode ? { permissionMode: parsed.data.permissionMode } : {}),
    ...(parsed.data.speedMode ? { speedMode: parsed.data.speedMode } : {}),
    allowPaidFallback: false,
  };
  persistStore();
  res.json({ user: userRec.profile });
});

app.get('/api/home/context', async (req, res) => {
  const rawHour = req.query.hour !== undefined ? Number(req.query.hour) : undefined;
  const rawLat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
  const rawLon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
  const context = await generateDynamicHomeContext({
    ownerId: req.auth!.ownerId,
    assistantName: req.auth!.user.preferences.assistantName || 'Rare',
    preferredUserName: req.auth!.user.preferences.preferredUserName || '',
    clientHour: typeof rawHour === 'number' && Number.isFinite(rawHour) ? Math.floor(rawHour) : undefined,
    lat: typeof rawLat === 'number' && Number.isFinite(rawLat) && Math.abs(rawLat) <= 90 ? rawLat : undefined,
    lon: typeof rawLon === 'number' && Number.isFinite(rawLon) && Math.abs(rawLon) <= 180 ? rawLon : undefined,
  });
  res.json(context);
});

// ---------------------------------------------------------------------------
// Chat Threads & Streaming Assistant
// ---------------------------------------------------------------------------
app.get('/api/chat/threads', (req, res) => {
  const store = loadStore();
  const threads = Object.values(store.threads)
    .filter((t) => t.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ threads });
});

app.post('/api/chat/threads', (req, res) => {
  const store = loadStore();
  const id = `thr-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const thread: ChatThread = {
    id,
    ownerId: req.auth!.ownerId,
    title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 80) : 'New conversation',
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
  store.threads[id] = thread;
  persistStore();
  res.status(201).json({ thread });
});

app.delete('/api/chat/threads/:id', (req, res) => {
  const store = loadStore();
  const thread = store.threads[req.params.id];
  if (!thread || thread.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  delete store.threads[req.params.id];
  persistStore();
  res.json({ ok: true });
});

app.delete('/api/chat/threads/:threadId/messages/:messageId', (req, res) => {
  const store = loadStore();
  const thread = store.threads[req.params.threadId];
  if (!thread || thread.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const idx = thread.messages.findIndex((m) => m.id === req.params.messageId);
  if (idx === -1) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  thread.messages.splice(idx, 1);
  thread.updatedAt = new Date().toISOString();
  persistStore();
  res.json({ ok: true, thread });
});

app.post('/api/chat/threads/:threadId/share', (req, res) => {
  const store = loadStore();
  const thread = store.threads[req.params.threadId];
  if (!thread || thread.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  if (!store.sharedChats) store.sharedChats = {};
  const shareId = `chat-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  store.sharedChats[shareId] = {
    id: shareId,
    ownerId: req.auth!.ownerId,
    threadId: thread.id,
    title: thread.title,
    messages: thread.messages.map((m) => ({
      role: m.role,
      text: m.text,
      modelUsed: m.modelUsed,
      createdAt: m.createdAt,
    })),
    createdAt: now,
  };
  persistStore();
  const urlPath = `/shared/chat/${shareId}`;
  res.status(201).json({ shareId, url: urlPath });
});

app.get('/api/shared/chat/:shareId', (req, res) => {
  const store = loadStore();
  const shared = store.sharedChats?.[req.params.shareId];
  if (!shared) {
    res.status(404).json({ error: 'Shared chat not found.' });
    return;
  }
  res.json({
    id: shared.id,
    title: shared.title,
    messages: shared.messages,
    createdAt: shared.createdAt,
  });
});

function escapeHtmlSafe(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

app.get('/shared/chat/:shareId', (req, res) => {
  const store = loadStore();
  const shared = store.sharedChats?.[req.params.shareId];
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!shared) {
    res.status(404).send(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chat Not Found</title><style>body{font-family:system-ui,sans-serif;background:#0b1020;color:#eef2ff;padding:2rem}</style></head><body><h1>Shared chat not found</h1><p>This link may have expired or been removed.</p></body></html>'
    );
    return;
  }
  const safeTitle = escapeHtmlSafe(shared.title || 'Shared Conversation');
  const safeDate = escapeHtmlSafe(new Date(shared.createdAt).toLocaleString());
  const bodyHtml = shared.messages
    .map((m) => {
      const isUser = m.role === 'user';
      const label = isUser ? 'User' : m.modelUsed ? `Rare (${escapeHtmlSafe(m.modelUsed)})` : 'Rare';
      const msgText = escapeHtmlSafe(m.text);
      const time = escapeHtmlSafe(new Date(m.createdAt).toLocaleString());
      return `<article class="msg ${isUser ? 'user' : 'assistant'}"><div class="meta"><strong>${label}</strong> · <span>${time}</span></div><div class="text">${msgText}</div></article>`;
    })
    .join('\n');
  res.send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
  body{margin:0;background:#0b1020;color:#eef2ff;font-family:system-ui,-apple-system,sans-serif;line-height:1.55}
  main{max-width:780px;margin:0 auto;padding:24px 16px 48px}
  header{border-bottom:1px solid rgba(255,255,255,.12);padding-bottom:16px;margin-bottom:24px}
  h1{font-size:1.35rem;margin:0 0 6px}
  .sub{font-size:.82rem;color:#94a3b8;margin:0}
  .msg{padding:14px 16px;border-radius:12px;margin-bottom:14px;border:1px solid rgba(255,255,255,.1)}
  .msg.user{background:#1e3a8a33;border-color:rgba(96,165,250,.35)}
  .msg.assistant{background:#111827}
  .meta{font-size:.75rem;color:#94a3b8;margin-bottom:8px}
  .text{white-space:pre-wrap;word-break:break-word;font-size:.93rem}
</style>
</head>
<body>
<main>
  <header>
    <h1>${safeTitle}</h1>
    <p class="sub">Shared conversation snapshot · ${safeDate} · ${shared.messages.length} message(s)</p>
  </header>
  ${bodyHtml || '<p class="sub">No messages in this snapshot.</p>'}
</main>
</body>
</html>`);
});

app.post('/api/chat/threads/:threadId/export-document', (req, res) => {
  const store = loadStore();
  const thread = store.threads[req.params.threadId];
  if (!thread || thread.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const ownerId = req.auth!.ownerId;
  const now = new Date().toISOString();
  const title = `Chat: ${thread.title}`.slice(0, 100);
  const lines: string[] = [
    `# ${thread.title}`,
    `Exported: ${new Date(now).toLocaleString()}`,
    `Messages: ${thread.messages.length}`,
    '',
    '---',
    '',
  ];
  for (const m of thread.messages) {
    const speaker = m.role === 'user' ? 'User' : `Rare${m.modelUsed ? ` (${m.modelUsed})` : ''}`;
    lines.push(`## ${speaker} — ${new Date(m.createdAt).toLocaleString()}`);
    lines.push('');
    lines.push(m.text);
    lines.push('');
  }
  const contentText = lines.join('\n').trim();
  const docId = `doc-${crypto.randomUUID().slice(0, 8)}`;
  const doc: DocumentItem = {
    id: docId,
    ownerId,
    title,
    sourceType: 'created',
    mimeType: 'text/markdown',
    sizeBytes: Buffer.byteLength(contentText, 'utf8'),
    contentText,
    sha256: sha256Hex(contentText),
    pdfExportReady: true,
    createdAt: now,
    updatedAt: now,
  };
  store.documents[docId] = doc;
  persistStore();
  appendAudit({
    ownerId,
    action: 'chat.export_document',
    actor: ownerId,
    outcome: 'succeeded',
    detail: `Exported conversation "${thread.title}" (${thread.messages.length} messages) to document "${doc.title}".`,
    evidence: docId,
  });
  res.status(201).json({ document: doc });
});

app.post('/api/chat/stream', aiLimiter, async (req: Request, res: Response) => {
  const parsed = z
    .object({
      threadId: z.string().optional(),
      message: z.string().min(1).max(8000),
      modelId: z.string().optional(),
      autoTaskMode: z.boolean().optional(),
      executionMode: z.enum(['plan', 'work']).optional(),
      permissionMode: z.enum(['ask', 'auto']).optional(),
      speedMode: z.enum(['fast', 'balanced', 'deep']).optional(),
      bypassGates: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Message text is required.' });
    return;
  }

  const store = loadStore();
  const ownerId = req.auth!.ownerId;
  let thread: ChatThread | undefined = parsed.data.threadId ? store.threads[parsed.data.threadId] : undefined;
  if (thread && thread.ownerId !== ownerId) {
    res.status(403).json({ error: 'Access denied to this conversation.' });
    return;
  }
  if (!thread) {
    const id = `thr-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    thread = {
      id,
      ownerId,
      title: parsed.data.message.slice(0, 56).trim(),
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    store.threads[id] = thread;
  }

  const userMsg: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'user',
    text: parsed.data.message.trim(),
    createdAt: new Date().toISOString(),
  };
  thread.messages.push(userMsg);
  if (thread.title === 'New conversation') {
    thread.title = userMsg.text.slice(0, 56).trim();
  }
  thread.updatedAt = new Date().toISOString();
  persistStore();

  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  sendEvent('thread', { threadId: thread.id, userMessage: userMsg });

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const effectiveExecMode = parsed.data.executionMode || req.auth!.user.preferences.executionMode || 'work';
  const effectivePermMode = parsed.data.permissionMode || req.auth!.user.preferences.permissionMode || 'auto';
  const effectiveSpeedMode = parsed.data.speedMode || req.auth!.user.preferences.speedMode || 'fast';
  const bypassGates = Boolean(parsed.data.bypassGates);

  // Detect connected plugin intent or sensitive/action cues BEFORE mutating state
  const lowerMsg = userMsg.text.toLowerCase();
  const pluginIntent = parsed.data.autoTaskMode !== false ? detectPluginIntent(userMsg.text) : null;
  const actionCue = /\b(set (?:an )?alarm|wake me at|turn (?:on|off) (?:wi-?fi|bluetooth|mobile data|airplane mode|location|hotspot|flashlight|torch|battery saver|auto.?rotate|nfc|do not disturb|dnd)|set brightness|dim screen|set volume|mute|vibrate|ring mode|save (?:a )?note|create (?:a )?(?:task|document|pdf|deck|slides|poster|graphic|project|app|website|study guide|quiz|csv|spreadsheet|table)|plan (?:a )?task|run task|build (?:an?|the) (?:app|website|project)|research\s+|self[- ]build|upgrade rare|capability gap|deploy|publish|push to github|orchestrate|multi[- ]agent|autonomous mission|run mission)\b/i;
  const multiCapabilityMatches = [
    /(research|investigate|compare|market|sources)/i.test(lowerMsg),
    /(document|report|plan|roadmap|pdf|memo)/i.test(lowerMsg),
    /(spreadsheet|csv|table|budget|matrix)/i.test(lowerMsg),
    /(slide|presentation|deck|pptx)/i.test(lowerMsg),
    /(build|create|code|app|website|project|module)/i.test(lowerMsg),
    /(self[- ]build|upgrade rare|capability gap)/i.test(lowerMsg),
    /(alarm|wifi|wi-fi|bluetooth|do not disturb|dnd|open app|tap|swipe)/i.test(lowerMsg),
  ].filter(Boolean).length;
  const wantsAutonomousMission =
    /\b(orchestrate|multi[- ]agent|autonomous mission|run mission)\b/i.test(lowerMsg) ||
    multiCapabilityMatches >= 2;
  const isActionRequest = Boolean(pluginIntent) || wantsAutonomousMission || actionCue.test(userMsg.text);
  const isSensitive = Boolean(pluginIntent?.sensitive) || isSensitiveTaskText(userMsg.text);

  const inferredDepartments = [
    /(research|investigate|compare|market|sources)/i.test(lowerMsg) ? 'Research' : '',
    /(document|report|plan|roadmap|pdf|memo)/i.test(lowerMsg) ? 'Documents' : '',
    /(spreadsheet|csv|table|budget|matrix)/i.test(lowerMsg) ? 'Spreadsheets' : '',
    /(slide|presentation|deck|pptx|poster|graphic)/i.test(lowerMsg) ? 'Studio' : '',
    /(build|create|code|app|website|project|module|deploy|publish|github)/i.test(lowerMsg) ? 'Project Build' : '',
    /(self[- ]build|upgrade rare|capability gap)/i.test(lowerMsg) ? 'Self-Build' : '',
    /(alarm|wifi|wi-fi|bluetooth|do not disturb|dnd|open app|tap|swipe)/i.test(lowerMsg) ? 'Tasks & Device' : '',
  ].filter(Boolean);

  // PLAN MODE: present a crisp step-by-step Execution Plan before running anything
  if (!bypassGates && effectiveExecMode === 'plan' && isActionRequest) {
    const planId = `plan-${crypto.randomUUID().slice(0, 8)}`;
    const plannedAction = pluginIntent || {
      kind: 'chat_execute' as const,
      originalMessage: userMsg.text,
      sensitive: isSensitive,
      summary: userMsg.text.slice(0, 140),
    };
    const steps = pluginIntent?.pluginId
      ? [
          `Verify your ${pluginIntent.pluginId} plugin connection and permissions.`,
          `Execute action: ${pluginIntent.summary}.`,
          'Return the structured result directly inside this conversation.',
        ]
      : wantsAutonomousMission
      ? [
          `Decompose objective across ${inferredDepartments.join(', ') || 'multiple departments'} (speed: ${effectiveSpeedMode}).`,
          'Run independent specialist agent nodes in parallel with shared memory handoffs.',
          'Stream live agent progress both inside Chat and each target workspace, then run QA checks.',
        ]
      : [
          `Route request to ${inferredDepartments[0] || 'the best workspace tool'} (speed: ${effectiveSpeedMode}).`,
          isSensitive
            ? 'Pause for explicit sensitive-action confirmation before making changes.'
            : 'Execute using the best healthy free model route with automatic failover.',
          'Save outputs to your workspace and display a live linked card here in Chat.',
        ];
    const executionPlan: ChatExecutionPlan = {
      id: planId,
      title: pluginIntent?.pluginId
        ? `Plan: ${pluginIntent.pluginId} action`
        : wantsAutonomousMission
        ? `Multi-Agent Plan (${inferredDepartments.length || 2} departments)`
        : 'Execution Plan',
      summary: plannedAction.summary,
      steps,
      riskLevel: isSensitive ? 'high' : pluginIntent || wantsAutonomousMission ? 'medium' : 'low',
      requiresApproval: true,
      status: 'pending',
      action: plannedAction,
    };
    const planText = `Here is my plan before taking action:\n\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;
    sendEvent('execution_plan', { plan: executionPlan });
    sendEvent('delta', { text: planText });
    const assistantMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: planText,
      modelUsed: 'rare-planner',
      executionPlan,
      createdAt: new Date().toISOString(),
    };
    thread.messages.push(assistantMsg);
    thread.updatedAt = new Date().toISOString();
    persistStore();
    sendEvent('done', { message: assistantMsg });
    res.end();
    return;
  }

  // PERMISSION GATE: Ask mode always pauses for actions; Auto mode pauses ONLY for critical/sensitive actions
  if (!bypassGates && isActionRequest && (effectivePermMode === 'ask' || isSensitive)) {
    const permId = `perm-${crypto.randomUUID().slice(0, 8)}`;
    const plannedAction = pluginIntent || {
      kind: 'chat_execute' as const,
      originalMessage: userMsg.text,
      sensitive: isSensitive,
      summary: userMsg.text.slice(0, 140),
    };
    const permissionRequest: ChatPermissionRequest = {
      id: permId,
      title: isSensitive ? 'Sensitive action approval needed' : 'Permission required',
      detail: isSensitive
        ? `This request looks sensitive or destructive ("${plannedAction.summary}"). Confirm before Rare proceeds.`
        : `Rare wants to run: ${plannedAction.summary}${inferredDepartments.length ? ` (${inferredDepartments.join(', ')})` : ''}.`,
      riskLevel: isSensitive ? 'high' : 'low',
      sensitive: isSensitive,
      status: 'pending',
      action: plannedAction,
    };
    const permText = isSensitive
      ? `Before I proceed, please confirm this sensitive action: **${plannedAction.summary}**.`
      : `Permission needed to run: **${plannedAction.summary}**.`;
    sendEvent('permission_request', { permission: permissionRequest });
    sendEvent('delta', { text: permText });
    const assistantMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: permText,
      modelUsed: 'rare-guard',
      permissionRequest,
      createdAt: new Date().toISOString(),
    };
    thread.messages.push(assistantMsg);
    thread.updatedAt = new Date().toISOString();
    persistStore();
    sendEvent('done', { message: assistantMsg });
    res.end();
    return;
  }

  // Execute live plugin action directly when matched & allowed
  if (pluginIntent?.kind === 'plugin_action' && pluginIntent.pluginId && pluginIntent.action) {
    const result = await executePluginAction(
      ownerId,
      pluginIntent.pluginId,
      pluginIntent.action,
      pluginIntent.params || {}
    );
    const replyText = result.ok
      ? `**${result.summary}**\n\n\`\`\`json\n${JSON.stringify(result.data, null, 2).slice(0, 5000)}\n\`\`\``
      : `Could not run **${pluginIntent.pluginId}** (${pluginIntent.action}): ${result.error}`;
    sendEvent('delta', { text: replyText });
    const assistantMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: replyText,
      modelUsed: `plugin:${pluginIntent.pluginId}`,
      createdAt: new Date().toISOString(),
    };
    thread.messages.push(assistantMsg);
    thread.updatedAt = new Date().toISOString();
    persistStore();
    appendAudit({
      ownerId,
      action: `plugin.${pluginIntent.pluginId}.${pluginIntent.action}`,
      actor: ownerId,
      provider: pluginIntent.pluginId,
      outcome: result.ok ? 'succeeded' : 'failed',
      detail: result.ok ? result.summary : (result.error || 'Plugin action failed'),
    });
    sendEvent('done', { message: assistantMsg });
    res.end();
    return;
  }

  if (parsed.data.autoTaskMode !== false && wantsAutonomousMission) {
    try {
      const mission = await createMission({
        ownerId,
        objective: userMsg.text,
        preferredModelId: parsed.data.modelId || req.auth!.user.preferences.defaultModelId,
        useAiPlanner: effectiveSpeedMode !== 'fast',
        autoStart: true,
      });
      sendEvent('mission_created', { mission });
      const introText = mission.approvalRequired
        ? `Mission queued at **safety approval gate** (${mission.complexity}, ${mission.nodes.length} DAG nodes): ${mission.approvalRequired.reason}`
        : `Dispatched **${mission.complexity.replace('_', ' ')} autonomous mission** (\`${mission.id}\`) with ${mission.teamStrategy.activeAgentIds.length} specialist agent(s) across ${mission.nodes.length} dependency node(s).\n\n${mission.teamStrategy.summary}`;
      sendEvent('delta', { text: introText });
      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: introText,
        modelUsed: 'rare-orchestrator',
        routeReason: mission.teamStrategy.summary,
        linkedMissionId: mission.id,
        createdAt: new Date().toISOString(),
      };
      thread.messages.push(assistantMsg);
      thread.updatedAt = new Date().toISOString();
      persistStore();
      sendEvent('done', { message: assistantMsg });
      res.end();
      return;
    } catch (missionErr) {
      console.error('Autonomous mission dispatch error:', missionErr);
    }
  }

  // Check for single-workspace integrated command (Documents, Studio, Coding, Research, Scheduled Tasks, Offline Device Sandbox)
  if (parsed.data.autoTaskMode !== false) {
    try {
      const dispatched = await executeIntegratedRequest({
        ownerId,
        text: userMsg.text,
        modelId: parsed.data.modelId || req.auth!.user.preferences.defaultModelId,
        forceDispatch: false,
      });
      if (dispatched.handled) {
        sendEvent('artifacts', {
          linkedArtifacts: dispatched.linkedArtifacts,
          touchedWorkspaces: dispatched.touchedWorkspaces,
          taskCategory: dispatched.taskCategory,
          modelUsed: dispatched.modelUsed,
          switchedFrom: dispatched.switchedFrom,
        });
        sendEvent('delta', { text: dispatched.summaryText });
        const assistantMsg: ChatMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: dispatched.summaryText,
          modelUsed: dispatched.modelUsed,
          taskCategory: dispatched.taskCategory,
          switchedFrom: dispatched.switchedFrom,
          routeReason: dispatched.routeReason,
          linkedArtifacts: dispatched.linkedArtifacts,
          createdAt: new Date().toISOString(),
        };
        thread.messages.push(assistantMsg);
        thread.updatedAt = new Date().toISOString();
        persistStore();
        appendAudit({
          ownerId,
          action: `router.${dispatched.intent}`,
          actor: ownerId,
          provider: dispatched.modelUsed,
          outcome: 'succeeded',
          detail: `Dispatched integrated command across: ${dispatched.touchedWorkspaces.join(', ') || 'chat'}.`,
        });
        sendEvent('done', { message: assistantMsg });
        res.end();
        return;
      }
    } catch (dispatchErr) {
      console.error('Integrated router error:', dispatchErr);
    }
  }

  // Legacy durable task cue fallback
  let linkedTaskId: string | undefined;

  if (parsed.data.autoTaskMode !== false && /\b(set (?:an )?alarm|wake me at|turn (?:on|off) (?:wi-?fi|do not disturb|dnd)|set brightness|dim screen|save (?:a )?note|create (?:a )?task|plan (?:a )?task|run task)\b/i.test(userMsg.text)) {
    try {
      const task = await createDurableTask({
        ownerId,
        objective: userMsg.text,
        workspace: 'tasks',
        requestedModelId: parsed.data.modelId || req.auth!.user.preferences.defaultModelId,
        useAiPlanner: false,
      });
      linkedTaskId = task.id;
      sendEvent('task_created', { task });
    } catch {
      // Non-fatal; continue streaming chat reply
    }
  }

  // Detect natural-language custom assistant name or preferred user name updates
  const userRec = store.users[ownerId];
  let prefsUpdated = false;
  let assistantName = userRec?.profile.preferences.assistantName || req.auth!.user.preferences.assistantName || 'Rare';
  let preferredUserName = userRec?.profile.preferences.preferredUserName || req.auth!.user.preferences.preferredUserName || '';

  const userNameMatch = userMsg.text.match(
    /\b(?:call me|you can call me|address me as|my name is|i(?:'m| am) called)\s+["']?([A-Za-z][A-Za-z0-9'\-\s]{0,28}?)["']?(?:[.!,?]|$|\s+(?:from now|please|and|permanently))/i
  );
  if (userNameMatch && userRec) {
    const cleaned = userNameMatch[1].trim().replace(/\s+/g, ' ');
    if (cleaned.length >= 1 && cleaned.length <= 32 && !/^(back|later|now|today|tomorrow|there)$/i.test(cleaned)) {
      userRec.profile.preferences.preferredUserName = cleaned;
      preferredUserName = cleaned;
      prefsUpdated = true;
    }
  }

  const assistantNameMatch = userMsg.text.match(
    /\b(?:your name is(?: now)?|rename yourself(?: to)?|change your name to|from now on your name is|i(?:'ll| will) call you|call yourself)\s+["']?([A-Za-z][A-Za-z0-9'\-\s]{0,24}?)["']?(?:[.!,?]|$|\s+(?:from now|please|instead|permanently))/i
  );
  if (assistantNameMatch && userRec) {
    const cleaned = assistantNameMatch[1].trim().replace(/\s+/g, ' ');
    if (cleaned.length >= 1 && cleaned.length <= 28 && !/^(a|an|the|not|still|always)$/i.test(cleaned)) {
      userRec.profile.preferences.assistantName = cleaned;
      assistantName = cleaned;
      prefsUpdated = true;
    }
  }

  if (prefsUpdated && userRec) {
    persistStore();
    appendAudit({
      ownerId,
      action: 'identity.update',
      actor: ownerId,
      outcome: 'succeeded',
      detail: `Updated saved identity preferences (assistant: "${assistantName}", user: "${preferredUserName || 'unset'}").`,
    });
    sendEvent('preferences_updated', { user: userRec.profile });
  }

  const historyLimit = effectiveSpeedMode === 'fast' ? 8 : effectiveSpeedMode === 'balanced' ? 12 : 16;
  const historyInput = thread.messages.slice(-historyLimit).map((m) => ({
    type: m.role === 'user' ? 'user_input' : 'model_output',
    content: [{ type: 'text', text: m.text }],
  }));

  const identityNote = [
    `Your current name is "${assistantName}". Always refer to yourself as "${assistantName}" if asked your name.`,
    preferredUserName
      ? `The user prefers to be called "${preferredUserName}". Use their preferred name naturally when appropriate and remember it permanently.`
      : `If the user tells you what to call them, acknowledge that you have remembered it permanently.`,
    prefsUpdated
      ? `Note: The user's message just updated saved names in settings (assistant="${assistantName}", preferredUser="${preferredUserName || 'unset'}"). Confirm this clearly.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isTrivialGreeting = /^(hi|hello|hey|yo|good (morning|afternoon|evening)|thanks|thank you|ok|okay|bye|goodbye)[.!?\s]*$/i.test(
    userMsg.text.trim()
  );
  const isPureSelfIntro = /^(who are you|what is your name|what are your capabilities|what can you do)\??$/i.test(
    userMsg.text.trim()
  );
  const useLiveSearch = !linkedTaskId && !isTrivialGreeting && !isPureSelfIntro && effectiveExecMode !== 'plan';

  const liveSearch = useLiveSearch
    ? await runLiveMultiSourceSearch(userMsg.text).catch(() => ({ query: '', results: [], contextBlock: '' }))
    : { query: '', results: [], contextBlock: '' };

  const selfAwarenessContext = buildSelfAwarenessPrompt(ownerId, userMsg.text, app);
  const searchBlock = liveSearch.contextBlock ? `\n\n${liveSearch.contextBlock}` : '';
  const systemInstruction = linkedTaskId
    ? `You are ${assistantName}, a calm, capable personal assistant and computer workspace. ${identityNote}\n\n${selfAwarenessContext}\n\nAcknowledge that you queued durable task ${linkedTaskId} for the user's request ("${userMsg.text}"). Explain honestly that physical device hardware actions require the paired Rare Android Companion app (with AccessibilityService), while sandbox actions run in the Web Sandbox Simulator. Be concise and direct.`
    : `You are ${assistantName}, a calm, precise, self-aware personal assistant and operating system. ${identityNote}\n\n${selfAwarenessContext}${searchBlock}\n\nDistinguish requests for information from requests for action. Format responses cleanly with Markdown. Be truthful about live capabilities and never invent fake integrations.`;

  let assistantText = '';
  let citations: CitationSource[] = liveSearch.results.slice(0, 6).map((r) => ({
    title: r.title,
    url: r.url,
    domain: r.domain,
  }));
  let modelUsed = parsed.data.modelId || req.auth!.user.preferences.defaultModelId || 'auto';
  let switchedFrom: string | undefined;
  let routeReason = '';

  try {
    const result = await runStreamingInteraction({
      modelId: modelUsed,
      taskCategory: 'chat',
      preferFast: effectiveSpeedMode === 'fast',
      thinkingLevel: effectiveSpeedMode === 'fast' ? 'minimal' : effectiveSpeedMode === 'deep' ? 'medium' : 'low',
      input: historyInput,
      systemInstruction,
      signal: abortController.signal,
      onTextDelta: (delta) => {
        assistantText += delta;
        sendEvent('delta', { text: delta });
      },
      onModelSwitch: (info) => {
        switchedFrom = info.from;
        sendEvent('model_switched', info);
      },
    });
    modelUsed = result.modelUsed;
    switchedFrom = result.switchedFrom || switchedFrom;
    routeReason = result.routeReason;
    if (result.citations && result.citations.length > 0) {
      const seen = new Set(citations.map((c) => c.url));
      for (const c of result.citations) {
        if (!seen.has(c.url)) {
          seen.add(c.url);
          citations.push({ title: c.title, url: c.url, domain: c.domain });
        }
      }
      citations = citations.slice(0, 8);
    }
  } catch (err) {
    const classified = classifyUpstreamError(err);
    const interrupted = abortController.signal.aborted;
    if (!interrupted) {
      recordRuntimeError('chat.stream', `[HTTP ${classified.status}] ${classified.message}`);
      sendEvent('error', { message: classified.message, status: classified.status });
    }
    const errMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      text: assistantText || (interrupted ? 'Stopped by user.' : classified.message),
      modelUsed,
      switchedFrom,
      routeReason,
      linkedTaskId,
      interrupted,
      error: interrupted ? undefined : classified.message,
      createdAt: new Date().toISOString(),
    };
    thread.messages.push(errMsg);
    thread.updatedAt = new Date().toISOString();
    persistStore();
    sendEvent('done', { message: errMsg });
    res.end();
    return;
  }

  const assistantMsg: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    text: assistantText || (abortController.signal.aborted ? 'Stopped by user.' : 'No response text was returned by the model.'),
    modelUsed,
    switchedFrom,
    routeReason,
    linkedTaskId,
    citations: citations.length > 0 ? citations : undefined,
    interrupted: abortController.signal.aborted,
    createdAt: new Date().toISOString(),
  };
  thread.messages.push(assistantMsg);
  thread.updatedAt = new Date().toISOString();
  persistStore();

  appendAudit({
    ownerId,
    action: 'chat.reply',
    actor: ownerId,
    provider: modelUsed,
    outcome: 'succeeded',
    detail: `Generated streaming reply in thread ${thread.id}${switchedFrom ? ` (auto-switched from ${switchedFrom})` : ''}${linkedTaskId ? ` (enqueued task ${linkedTaskId})` : ''}.`,
  });

  sendEvent('done', { message: assistantMsg });
  res.end();
});

// Siri-style compact Assistant Overlay command dispatcher
app.post('/api/overlay/command', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      text: z.string().min(1).max(4000),
      modelId: z.string().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter or speak a command.' });
    return;
  }
  try {
    const result = await executeIntegratedRequest({
      ownerId: req.auth!.ownerId,
      text: parsed.data.text,
      modelId: parsed.data.modelId || req.auth!.user.preferences.defaultModelId,
      forceDispatch: true,
    });
    res.json(result);
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

// ---------------------------------------------------------------------------
// Durable Task Orchestrator & Device Sandbox
// ---------------------------------------------------------------------------
app.get('/api/tasks', (req, res) => {
  const store = loadStore();
  const tasks = Object.values(store.tasks)
    .filter((t) => t.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ tasks });
});

app.get('/api/tasks/:id', (req, res) => {
  const store = loadStore();
  const task = store.tasks[req.params.id];
  if (!task || task.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  res.json({ task });
});

app.post('/api/tasks', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      objective: z.string().min(3).max(1000),
      workspace: z.enum(['chat', 'tasks', 'documents', 'studio', 'research', 'projects', 'self-build', 'registry', 'settings']).default('tasks'),
      useAiPlanner: z.boolean().optional(),
      modelId: z.string().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a clear task objective (minimum 3 characters).' });
    return;
  }
  const task = await createDurableTask({
    ownerId: req.auth!.ownerId,
    objective: parsed.data.objective,
    workspace: parsed.data.workspace,
    requestedModelId: parsed.data.modelId || req.auth!.user.preferences.defaultModelId,
    useAiPlanner: parsed.data.useAiPlanner ?? true,
  });
  res.status(201).json({ task });
});

app.post('/api/tasks/:id/step', aiLimiter, async (req, res) => {
  const store = loadStore();
  const task = store.tasks[req.params.id];
  if (!task || task.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  const updated = await executeNextTaskStep(task);
  res.json({ task: updated, deviceState: getDeviceStateForUser(req.auth!.ownerId) });
});

app.post('/api/tasks/:id/run-all', aiLimiter, async (req, res) => {
  const store = loadStore();
  let task = store.tasks[req.params.id];
  if (!task || task.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  let guard = 0;
  while (guard < 8 && !['succeeded', 'failed', 'cancelled', 'paused', 'waiting_for_user', 'partially_completed'].includes(task.status)) {
    task = await executeNextTaskStep(task);
    guard += 1;
  }
  res.json({ task, deviceState: getDeviceStateForUser(req.auth!.ownerId) });
});

app.post('/api/tasks/:id/pause', (req, res) => {
  const store = loadStore();
  const task = store.tasks[req.params.id];
  if (!task || task.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  res.json({ task: transitionTaskStatus(task, 'paused') });
});

app.post('/api/tasks/:id/resume', (req, res) => {
  const store = loadStore();
  const task = store.tasks[req.params.id];
  if (!task || task.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  res.json({ task: transitionTaskStatus(task, 'resumed') });
});

app.post('/api/tasks/:id/cancel', (req, res) => {
  const store = loadStore();
  const task = store.tasks[req.params.id];
  if (!task || task.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  res.json({ task: transitionTaskStatus(task, 'cancelled') });
});

app.delete('/api/tasks/:id', (req, res) => {
  const store = loadStore();
  const task = store.tasks[req.params.id];
  if (!task || task.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  delete store.tasks[req.params.id];
  persistStore();
  res.json({ ok: true });
});

app.get('/api/device/state', (req, res) => {
  res.json({ deviceState: getDeviceStateForUser(req.auth!.ownerId) });
});

app.patch('/api/device/state', (req, res) => {
  const parsed = z
    .object({
      activeScreen: z.enum(['home', 'clock', 'settings', 'notes']).optional(),
      wifiEnabled: z.boolean().optional(),
      bluetoothEnabled: z.boolean().optional(),
      mobileDataEnabled: z.boolean().optional(),
      doNotDisturb: z.boolean().optional(),
      airplaneMode: z.boolean().optional(),
      locationEnabled: z.boolean().optional(),
      hotspotEnabled: z.boolean().optional(),
      flashlightEnabled: z.boolean().optional(),
      batterySaver: z.boolean().optional(),
      autoRotate: z.boolean().optional(),
      nfcEnabled: z.boolean().optional(),
      ringerMode: z.enum(['ring', 'vibrate', 'silent']).optional(),
      volume: z.number().min(0).max(100).optional(),
      brightness: z.number().min(10).max(100).optional(),
      toggleAlarmId: z.string().optional(),
      deleteAlarmId: z.string().optional(),
      addAlarm: z.object({ time: z.string().regex(/^\d{2}:\d{2}$/), label: z.string().max(80) }).optional(),
      addNote: z.object({ title: z.string().min(1).max(80), body: z.string().min(1).max(2000) }).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid device control update.' });
    return;
  }
  const device = getDeviceStateForUser(req.auth!.ownerId);
  if (parsed.data.activeScreen) device.activeScreen = parsed.data.activeScreen;
  if (typeof parsed.data.wifiEnabled === 'boolean') device.wifiEnabled = parsed.data.wifiEnabled;
  if (typeof parsed.data.bluetoothEnabled === 'boolean') device.bluetoothEnabled = parsed.data.bluetoothEnabled;
  if (typeof parsed.data.mobileDataEnabled === 'boolean') device.mobileDataEnabled = parsed.data.mobileDataEnabled;
  if (typeof parsed.data.doNotDisturb === 'boolean') device.doNotDisturb = parsed.data.doNotDisturb;
  if (typeof parsed.data.airplaneMode === 'boolean') {
    device.airplaneMode = parsed.data.airplaneMode;
    if (parsed.data.airplaneMode) {
      device.wifiEnabled = false;
      device.mobileDataEnabled = false;
      device.bluetoothEnabled = false;
    }
  }
  if (typeof parsed.data.locationEnabled === 'boolean') device.locationEnabled = parsed.data.locationEnabled;
  if (typeof parsed.data.hotspotEnabled === 'boolean') device.hotspotEnabled = parsed.data.hotspotEnabled;
  if (typeof parsed.data.flashlightEnabled === 'boolean') device.flashlightEnabled = parsed.data.flashlightEnabled;
  if (typeof parsed.data.batterySaver === 'boolean') device.batterySaver = parsed.data.batterySaver;
  if (typeof parsed.data.autoRotate === 'boolean') device.autoRotate = parsed.data.autoRotate;
  if (typeof parsed.data.nfcEnabled === 'boolean') device.nfcEnabled = parsed.data.nfcEnabled;
  if (parsed.data.ringerMode) device.ringerMode = parsed.data.ringerMode;
  if (typeof parsed.data.volume === 'number') device.volume = Math.round(parsed.data.volume);
  if (typeof parsed.data.brightness === 'number') device.brightness = Math.round(parsed.data.brightness);
  if (parsed.data.toggleAlarmId) {
    const alarm = device.alarms.find((a) => a.id === parsed.data.toggleAlarmId);
    if (alarm) alarm.enabled = !alarm.enabled;
  }
  if (parsed.data.deleteAlarmId) {
    device.alarms = device.alarms.filter((a) => a.id !== parsed.data.deleteAlarmId);
  }
  if (parsed.data.addAlarm) {
    device.alarms.push({
      id: `alarm-${crypto.randomUUID().slice(0, 6)}`,
      time: parsed.data.addAlarm.time,
      label: parsed.data.addAlarm.label,
      enabled: true,
    });
  }
  if (parsed.data.addNote) {
    device.notes.unshift({
      id: `note-${crypto.randomUUID().slice(0, 6)}`,
      title: parsed.data.addNote.title,
      body: parsed.data.addNote.body,
      updatedAt: new Date().toISOString(),
    });
  }
  device.lastUpdated = new Date().toISOString();
  persistStore();
  res.json({ deviceState: device });
});

// ---------------------------------------------------------------------------
// Documents (Upload, Safe URL Import, Summarize, Create, Convert to PDF)
// ---------------------------------------------------------------------------
app.get('/api/documents', (req, res) => {
  const store = loadStore();
  const docs = Object.values(store.documents)
    .filter((d) => d.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ documents: docs });
});

app.post('/api/documents/upload', upload.single('file'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Attach a supported file to upload.' });
    return;
  }
  const ownerId = req.auth!.ownerId;
  const ext = path.extname(req.file.originalname).toLowerCase();
  const id = `doc-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const hash = sha256Hex(req.file.buffer);
  let contentText = '';
  let hasBinary = false;

  if (DOC_TEXT_EXTS.has(ext) || (!DOC_OFFICE_EXTS.has(ext) && !DOC_BINARY_EXTS.has(ext) && req.file.mimetype?.startsWith('text/') && ext !== '.html' && ext !== '.htm')) {
    contentText = req.file.buffer.toString('utf8').slice(0, 120_000);
  } else if (ext === '.html' || ext === '.htm') {
    contentText = stripHtmlToText(req.file.buffer.toString('utf8')).slice(0, 120_000);
  } else if (DOC_OFFICE_EXTS.has(ext)) {
    saveBinaryDocument(id, ext, req.file.buffer);
    hasBinary = true;
    contentText = await extractOfficeOrArchiveText(req.file.buffer, ext);
  } else if (DOC_BINARY_EXTS.has(ext) || req.file.mimetype?.startsWith('image/')) {
    saveBinaryDocument(id, ext || '.bin', req.file.buffer);
    hasBinary = true;
    contentText = `[Binary ${(ext || 'file').replace('.', '').toUpperCase()} uploaded — ${req.file.size.toLocaleString()} bytes. Use Summarize or Extract to analyze contents.]`;
  }

  const doc: DocumentItem = {
    id,
    ownerId,
    title: path.basename(req.file.originalname, ext).replace(/[_-]+/g, ' '),
    sourceType: 'upload',
    originalFilename: req.file.originalname,
    mimeType: req.file.mimetype || 'application/octet-stream',
    sizeBytes: req.file.size,
    contentText,
    sha256: hash,
    hasBinary,
    pdfExportReady: true,
    createdAt: now,
    updatedAt: now,
  };

  const store = loadStore();
  store.documents[id] = doc;
  persistStore();

  appendAudit({
    ownerId,
    action: 'document.upload',
    actor: ownerId,
    outcome: 'succeeded',
    detail: `Uploaded ${doc.originalFilename} (${doc.sizeBytes} bytes).`,
    evidence: `sha256:${hash.slice(0, 12)}`,
  });

  res.status(201).json({ document: doc });
});

app.post('/api/documents/import-url', aiLimiter, async (req, res) => {
  const parsed = z.object({ url: z.string().url() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid http:// or https:// URL.' });
    return;
  }
  const check = validateExternalUrl(parsed.data.url);
  if (!check.ok) {
    res.status(400).json({ error: check.reason });
    return;
  }
  const ownerId = req.auth!.ownerId;
  let title = extractSafeDomain(check.url.toString()) || 'Imported link';
  let contentText = '';
  let summary = '';

  try {
    const result = await runInteraction({
      modelId: req.auth!.user.preferences.defaultModelId,
      input: `Read the online document at ${check.url.toString()} and extract its main content faithfully as clean structured Markdown. Include a title line starting with "# ".`,
      tools: [{ type: 'url_context' }],
    });
    const out = (result.interaction.output_text || '').trim();
    const headingMatch = out.match(/^#\s+(.+)$/m);
    if (headingMatch) title = headingMatch[1].trim().slice(0, 100);
    contentText = out || `Imported URL reference: ${check.url.toString()}`;
    summary = out.slice(0, 400);
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: `Could not fetch URL via document reader: ${classified.message}` });
    return;
  }

  const now = new Date().toISOString();
  const id = `doc-${crypto.randomUUID().slice(0, 8)}`;
  const doc: DocumentItem = {
    id,
    ownerId,
    title,
    sourceType: 'url',
    sourceUrl: check.url.toString(),
    mimeType: 'text/markdown',
    sizeBytes: Buffer.byteLength(contentText, 'utf8'),
    contentText,
    summary,
    sha256: sha256Hex(contentText),
    pdfExportReady: true,
    createdAt: now,
    updatedAt: now,
  };
  const store = loadStore();
  store.documents[id] = doc;
  persistStore();

  appendAudit({
    ownerId,
    action: 'document.import_url',
    actor: ownerId,
    outcome: 'succeeded',
    detail: `Imported document from ${extractSafeDomain(check.url.toString())}.`,
    evidence: doc.id,
  });

  res.status(201).json({ document: doc });
});

app.post('/api/documents', (req, res) => {
  const parsed = z
    .object({
      title: z.string().min(1).max(120),
      contentText: z.string().min(1).max(120_000),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Title and document content are required.' });
    return;
  }
  const now = new Date().toISOString();
  const id = `doc-${crypto.randomUUID().slice(0, 8)}`;
  const doc: DocumentItem = {
    id,
    ownerId: req.auth!.ownerId,
    title: parsed.data.title.trim(),
    sourceType: 'created',
    mimeType: 'text/markdown',
    sizeBytes: Buffer.byteLength(parsed.data.contentText, 'utf8'),
    contentText: parsed.data.contentText,
    sha256: sha256Hex(parsed.data.contentText),
    pdfExportReady: true,
    createdAt: now,
    updatedAt: now,
  };
  const store = loadStore();
  store.documents[id] = doc;
  persistStore();
  res.status(201).json({ document: doc });
});

app.post('/api/documents/:id/analyze', aiLimiter, async (req, res) => {
  const store = loadStore();
  const doc = store.documents[req.params.id];
  if (!doc || doc.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  const mode = req.body?.mode === 'extract' ? 'extract' : 'summarize';
  const prompt =
    mode === 'extract'
      ? 'Extract the key facts, action items, dates, and requirements as crisp bullet points.'
      : 'Write a clear, concise executive summary of this document followed by 3 to 5 key takeaways.';

  try {
    let input: unknown = `${prompt}\n\nDocument title: ${doc.title}\n\n${doc.contentText.slice(0, 60_000)}`;
    if (doc.hasBinary && doc.originalFilename) {
      const ext = path.extname(doc.originalFilename).toLowerCase();
      const buf = readBinaryDocument(doc.id, ext);
      if (buf) {
        const blockType = ext === '.pdf' ? 'document' : 'image';
        input = [
          { type: blockType, mime_type: doc.mimeType, data: buf.toString('base64') },
          { type: 'text', text: prompt },
        ];
      }
    }
    const result = await runInteraction({
      modelId: req.auth!.user.preferences.defaultModelId,
      taskCategory: 'documents',
      input,
    });
    const output = (result.interaction.output_text || '').trim();
    if (mode === 'summarize') {
      doc.summary = output;
    } else {
      doc.extractedPoints = output
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*•\d.]+\s*/, '').trim())
        .filter((l) => l.length > 4)
        .slice(0, 20);
    }
    doc.updatedAt = new Date().toISOString();
    persistStore();
    res.json({ document: doc, modelUsed: result.modelUsed, routeReason: result.routeReason });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

app.get('/api/documents/:id/export-pdf', async (req, res) => {
  const store = loadStore();
  const doc = store.documents[req.params.id];
  if (!doc || doc.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  try {
    const pdfBytes = await generateDocumentPdf({
      title: doc.title,
      subtitle: doc.sourceUrl ? `Source: ${doc.sourceUrl}` : doc.originalFilename ? `Original file: ${doc.originalFilename}` : 'Created in Rare',
      bodyText: doc.summary && doc.hasBinary ? `${doc.summary}\n\n${doc.contentText}` : doc.contentText,
    });
    const safeFilename = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-document';
    appendAudit({
      ownerId: req.auth!.ownerId,
      action: 'document.export_pdf',
      actor: req.auth!.ownerId,
      outcome: 'succeeded',
      detail: `Converted "${doc.title}" to downloadable PDF (${pdfBytes.byteLength} bytes).`,
      evidence: `sha256:${sha256Hex(Buffer.from(pdfBytes)).slice(0, 12)}`,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.pdf"`);
    res.setHeader('Content-Length', String(pdfBytes.byteLength));
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'PDF conversion failed.' });
  }
});

app.get('/api/documents/:id/export-pptx', async (req, res) => {
  const store = loadStore();
  const doc = store.documents[req.params.id];
  if (!doc || doc.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  try {
    const slides = buildSlidesFromText(doc.title, doc.summary && doc.hasBinary ? `${doc.summary}\n\n${doc.contentText}` : doc.contentText);
    const buffer = await generatePptxBuffer({
      title: doc.title,
      subtitle: doc.sourceUrl ? `Source: ${doc.sourceUrl}` : 'Exported by Rare',
      slides,
    });
    const safeFilename = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-deck';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.pptx"`);
    res.setHeader('Content-Length', String(buffer.byteLength));
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'PPTX export failed.' });
  }
});

app.get('/api/documents/:id/export-csv', (req, res) => {
  const store = loadStore();
  const doc = store.documents[req.params.id];
  if (!doc || doc.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  const safeFilename = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-sheet';
  const buf = Buffer.from(doc.contentText, 'utf8');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}.csv"`);
  res.setHeader('Content-Length', String(buf.byteLength));
  res.send(buf);
});

// Universal SSRF-safe public link reader (web articles, Telegram public previews, YouTube oEmbed metadata)
app.post('/api/links/read', aiLimiter, async (req, res) => {
  const parsed = z.object({ url: z.string().url() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid http:// or https:// URL.' });
    return;
  }
  try {
    const result = await readAnyPublicUrl(parsed.data.url);
    const now = new Date().toISOString();
    const id = `doc-${crypto.randomUUID().slice(0, 8)}`;
    const doc: DocumentItem = {
      id,
      ownerId: req.auth!.ownerId,
      title: result.title,
      sourceType: 'url',
      sourceUrl: result.sourceUrl,
      mimeType: 'text/plain',
      sizeBytes: Buffer.byteLength(result.contentText, 'utf8'),
      contentText: result.contentText,
      summary: result.contentText.slice(0, 500),
      sha256: sha256Hex(result.contentText),
      pdfExportReady: true,
      createdAt: now,
      updatedAt: now,
    };
    const store = loadStore();
    store.documents[id] = doc;
    persistStore();
    res.status(201).json({ document: doc, strategy: result.strategy, notice: result.notice });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Could not read that link.' });
  }
});

// Transcribe direct public audio URLs (with honest notice for DRM/streaming sites)
app.post('/api/documents/transcribe-url', aiLimiter, async (req, res) => {
  const parsed = z.object({ url: z.string().url(), title: z.string().max(100).optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid public http:// or https:// audio link.' });
    return;
  }
  const check = validateExternalUrl(parsed.data.url);
  if (!check.ok) {
    res.status(400).json({ error: check.reason });
    return;
  }
  const host = check.url.hostname.toLowerCase();
  if (/(youtube\.com|youtu\.be|spotify\.com|netflix\.com|instagram\.com|tiktok\.com|facebook\.com|x\.com|twitter\.com)/i.test(host)) {
    try {
      const meta = await readAnyPublicUrl(check.url.href);
      res.status(422).json({
        error: `${meta.title}: streaming/social platforms protect raw media streams behind DRM or login walls. Download the file yourself and upload it (up to 200 MB) to transcribe the full audio.`,
        metadata: meta,
      });
    } catch {
      res.status(422).json({
        error: 'This streaming/social link cannot be downloaded automatically due to platform DRM/login restrictions. Upload the audio or video file directly (up to 200 MB) to transcribe it.',
      });
    }
    return;
  }
  try {
    const fetchRes = await fetch(check.url.href, { signal: AbortSignal.timeout(25_000) });
    if (!fetchRes.ok) {
      res.status(400).json({ error: `Remote server returned HTTP ${fetchRes.status}.` });
      return;
    }
    const contentLen = Number(fetchRes.headers.get('content-length') || '0');
    if (contentLen > 200 * 1024 * 1024) {
      res.status(413).json({ error: 'Remote media file exceeds the 200 MB limit.' });
      return;
    }
    const ct = (fetchRes.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('audio/') && !ct.includes('video/') && !ct.includes('octet-stream')) {
      res.status(400).json({ error: `Link points to "${ct || 'unknown'}", not a direct audio or video file. Use "Read link" instead.` });
      return;
    }
    const buf = Buffer.from(await fetchRes.arrayBuffer());
    if (buf.byteLength > 200 * 1024 * 1024) {
      res.status(413).json({ error: 'Remote media file exceeds 200 MB.' });
      return;
    }
    const mime = ct.startsWith('audio/') ? ct.split(';')[0] : 'audio/mpeg';
    const result = await transcribeAudioBuffer(buf, mime, req.auth!.ownerId);
    const transcriptText = result.text || 'No speech detected.';
    const now = new Date().toISOString();
    const id = `doc-${crypto.randomUUID().slice(0, 8)}`;
    const doc: DocumentItem = {
      id,
      ownerId: req.auth!.ownerId,
      title: parsed.data.title?.trim() || path.basename(check.url.pathname) || `Transcript (${extractSafeDomain(check.url.href)})`,
      sourceType: 'transcript',
      sourceUrl: check.url.href,
      mimeType: mime,
      sizeBytes: Buffer.byteLength(transcriptText, 'utf8'),
      contentText: transcriptText,
      sha256: sha256Hex(transcriptText),
      pdfExportReady: true,
      transcribedByModel: result.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    const store = loadStore();
    store.documents[id] = doc;
    persistStore();
    res.status(201).json({
      document: doc,
      modelUsed: result.modelUsed,
      rawText: result.rawText,
      appliedCorrections: result.appliedCorrections,
    });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    recordRuntimeError('document.transcribe_url', `[HTTP ${classified.status}] ${classified.message}`);
    res.status(classified.status).json({ error: classified.message });
  }
});

// SSRF-safe direct public media downloader (never bypasses DRM)
app.post('/api/media/download', aiLimiter, async (req, res) => {
  const parsed = z.object({ url: z.string().url() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid public media URL.' });
    return;
  }
  const check = validateExternalUrl(parsed.data.url);
  if (!check.ok) {
    res.status(400).json({ error: check.reason });
    return;
  }
  const host = check.url.hostname.toLowerCase();
  if (/(youtube\.com|youtu\.be|netflix\.com|spotify\.com|tiktok\.com|instagram\.com|facebook\.com)/i.test(host)) {
    res.status(422).json({
      error: 'Direct downloading from DRM/login-protected streaming platforms is not supported. Only direct public media links (.mp4, .webm, .mov, .mp3, .wav) can be downloaded.',
    });
    return;
  }
  try {
    const upstream = await fetch(check.url.href, { signal: AbortSignal.timeout(25_000) });
    if (!upstream.ok) {
      res.status(400).json({ error: `Remote server returned HTTP ${upstream.status}.` });
      return;
    }
    const ct = (upstream.headers.get('content-type') || '').toLowerCase();
    const okMedia = ct.startsWith('video/') || ct.startsWith('audio/') || /\.(mp4|webm|mov|mp3|wav|m4a|ogg)$/i.test(check.url.pathname);
    if (!okMedia) {
      res.status(400).json({ error: `This link returned "${ct || 'non-media'}", not a direct video or audio file.` });
      return;
    }
    const contentLen = Number(upstream.headers.get('content-length') || '0');
    if (contentLen > 100 * 1024 * 1024) {
      res.status(413).json({ error: 'Direct media file exceeds the 100 MB proxy cap.' });
      return;
    }
    const filename = path.basename(check.url.pathname).replace(/[^a-zA-Z0-9._-]/g, '_') || 'rare-media';
    res.setHeader('Content-Type', ct || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Media download failed.' });
  }
});

app.delete('/api/documents/:id', (req, res) => {
  const store = loadStore();
  const doc = store.documents[req.params.id];
  if (!doc || doc.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  delete store.documents[req.params.id];
  persistStore();
  res.json({ ok: true });
});

app.patch('/api/documents/:id/transcript', (req, res) => {
  const store = loadStore();
  const doc = store.documents[req.params.id];
  if (!doc || doc.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  const parsed = z
    .object({
      contentText: z.string().min(1).max(200_000),
      learnFromEdit: z.boolean().default(true),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide updated transcript text.' });
    return;
  }
  const previousText = doc.contentText;
  const updatedText = parsed.data.contentText.trim();
  doc.contentText = updatedText;
  doc.sizeBytes = Buffer.byteLength(updatedText, 'utf8');
  doc.sha256 = sha256Hex(updatedText);
  doc.updatedAt = new Date().toISOString();
  persistStore();

  let learnedPairs: Array<{ fromPhrase: string; toPhrase: string }> = [];
  if (parsed.data.learnFromEdit && previousText !== updatedText) {
    learnedPairs = learnFromTranscriptEdit(
      req.auth!.ownerId,
      previousText,
      updatedText,
      'documents'
    ).learnedPairs;
  }
  res.json({ document: doc, learnedPairs });
});

// ---------------------------------------------------------------------------
// Adaptive Speech Learning Profile (User-Scoped Vocabulary & Corrections)
// ---------------------------------------------------------------------------
app.get('/api/speech-profile', (req, res) => {
  res.json({ profile: getSpeechProfile(req.auth!.ownerId) });
});

app.patch('/api/speech-profile', (req, res) => {
  const parsed = z
    .object({
      accentOrStyle: z.string().max(220).optional(),
      styleNotes: z.string().max(400).optional(),
      customVocabulary: z.array(z.string().max(64)).max(120).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid speech profile update.' });
    return;
  }
  const profile = updateSpeechProfileSettings(req.auth!.ownerId, parsed.data);
  res.json({ profile });
});

app.post('/api/speech-profile/vocab', (req, res) => {
  const parsed = z.object({ term: z.string().trim().min(1).max(64) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid word or name to remember.' });
    return;
  }
  const profile = addVocabularyTerm(req.auth!.ownerId, parsed.data.term);
  res.json({ profile });
});

app.post('/api/speech-profile/corrections', (req, res) => {
  const parsed = z
    .object({
      fromPhrase: z.string().max(120).optional(),
      toPhrase: z.string().max(120).optional(),
      rawText: z.string().max(12_000).optional(),
      correctedText: z.string().max(12_000).optional(),
      context: z.enum(['chat', 'documents', 'overlay', 'live_voice', 'manual']).default('manual'),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid speech correction payload.' });
    return;
  }
  if (parsed.data.fromPhrase && parsed.data.toPhrase) {
    const out = recordExplicitCorrection(
      req.auth!.ownerId,
      parsed.data.fromPhrase,
      parsed.data.toPhrase,
      parsed.data.context
    );
    res.status(201).json({
      profile: out.profile,
      learnedPairs: out.added ? [{ fromPhrase: out.added.fromPhrase, toPhrase: out.added.toPhrase }] : [],
    });
    return;
  }
  if (parsed.data.rawText && parsed.data.correctedText) {
    const out = learnFromTranscriptEdit(
      req.auth!.ownerId,
      parsed.data.rawText,
      parsed.data.correctedText,
      parsed.data.context
    );
    res.status(201).json({ profile: out.profile, learnedPairs: out.learnedPairs });
    return;
  }
  res.status(400).json({ error: 'Provide either fromPhrase/toPhrase or rawText/correctedText.' });
});

app.post('/api/speech-profile/apply', (req, res) => {
  const parsed = z
    .object({
      text: z.string().max(12_000),
      trackTranscription: z.boolean().default(false),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide text to normalize.' });
    return;
  }
  const adapted = applyLearnedSpeechCorrections(req.auth!.ownerId, parsed.data.text, {
    trackTranscription: parsed.data.trackTranscription,
  });
  res.json(adapted);
});

app.delete('/api/speech-profile/corrections/:id', (req, res) => {
  const profile = deleteSpeechCorrection(req.auth!.ownerId, req.params.id);
  res.json({ profile });
});

app.delete('/api/speech-profile', (req, res) => {
  const profile = resetSpeechProfile(req.auth!.ownerId);
  res.json({ profile });
});

// ---------------------------------------------------------------------------
// Audio Transcription (Chat voice notes & Documents audio/voice transcripts)
// ---------------------------------------------------------------------------
app.post('/api/audio/transcribe', aiLimiter, audioUpload.single('audio'), async (req, res) => {
  if (!req.file || req.file.size === 0) {
    res.status(400).json({ error: 'Attach a non-empty audio recording to transcribe.' });
    return;
  }
  try {
    const mimeType = resolveAudioMime(req.file);
    const result = await transcribeAudioBuffer(req.file.buffer, mimeType, req.auth!.ownerId);
    appendAudit({
      ownerId: req.auth!.ownerId,
      action: 'audio.transcribe',
      actor: req.auth!.ownerId,
      provider: result.modelUsed,
      outcome: 'succeeded',
      detail: `Transcribed ${req.file.size} bytes (${mimeType}) via ${result.modelUsed} (${result.appliedCorrections.length} learned fix(es)).`,
    });
    res.json({
      text: result.text,
      rawText: result.rawText,
      appliedCorrections: result.appliedCorrections,
      modelUsed: result.modelUsed,
    });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    recordRuntimeError('audio.transcribe', `[HTTP ${classified.status}] ${classified.message}`);
    res.status(classified.status).json({ error: classified.message });
  }
});

app.post('/api/documents/transcribe', aiLimiter, audioUpload.single('audio'), async (req, res) => {
  if (!req.file || req.file.size === 0) {
    res.status(400).json({ error: 'Attach a non-empty audio file or recording to transcribe.' });
    return;
  }
  try {
    const ownerId = req.auth!.ownerId;
    const mimeType = resolveAudioMime(req.file);
    const result = await transcribeAudioBuffer(req.file.buffer, mimeType, ownerId);
    const transcriptText = result.text || 'No speech detected in audio recording.';
    const rawTitle =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 100)
        : path.basename(req.file.originalname, path.extname(req.file.originalname)).replace(/[_-]+/g, ' ') ||
          `Transcript ${new Date().toLocaleString()}`;
    const now = new Date().toISOString();
    const id = `doc-${crypto.randomUUID().slice(0, 8)}`;
    const doc: DocumentItem = {
      id,
      ownerId,
      title: rawTitle,
      sourceType: 'transcript',
      originalFilename: req.file.originalname,
      mimeType,
      sizeBytes: Buffer.byteLength(transcriptText, 'utf8'),
      contentText: transcriptText,
      sha256: sha256Hex(transcriptText),
      pdfExportReady: true,
      transcribedByModel: result.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    const store = loadStore();
    store.documents[id] = doc;
    persistStore();

    appendAudit({
      ownerId,
      action: 'document.transcribe',
      actor: ownerId,
      provider: result.modelUsed,
      outcome: 'succeeded',
      detail: `Transcribed audio "${doc.originalFilename}" into document "${doc.title}" (${result.appliedCorrections.length} learned fix(es)).`,
      evidence: id,
    });

    res.status(201).json({
      document: doc,
      modelUsed: result.modelUsed,
      appliedCorrections: result.appliedCorrections,
    });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    recordRuntimeError('document.transcribe', `[HTTP ${classified.status}] ${classified.message}`);
    res.status(classified.status).json({ error: classified.message });
  }
});

// ---------------------------------------------------------------------------
// Grounded Research Workspace
// ---------------------------------------------------------------------------
app.get('/api/research', (req, res) => {
  const store = loadStore();
  const reports = Object.values(store.researchReports)
    .filter((r) => r.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ reports });
});

app.post('/api/research', aiLimiter, async (req, res) => {
  const parsed = z.object({ query: z.string().min(4).max(1000) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a research question (at least 4 characters).' });
    return;
  }
  const ownerId = req.auth!.ownerId;
  try {
    const result = await runInteraction({
      modelId: req.auth!.user.preferences.defaultModelId,
      taskCategory: 'research',
      tools: [{ type: 'google_search' }],
      systemInstruction:
        'You are Rare Research. Conduct thorough, evidence-backed research using web search. Structure the output clearly with Markdown headings: ## Overview, ## Verified Findings, ## Uncertainties & Limits, and ## Synthesis. Distinguish clearly between verified facts and open uncertainties.',
      input: parsed.data.query,
    });
    const text = (result.interaction.output_text || '').trim();
    const sourcesMap = new Map<string, CitationSource>();
    for (const step of result.interaction.steps ?? []) {
      if (step.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content as Array<Record<string, unknown>>) {
          if (block.type === 'text' && Array.isArray(block.annotations)) {
            for (const ann of block.annotations as Array<Record<string, unknown>>) {
              if (ann.type === 'url_citation' && typeof ann.url === 'string' && ann.url.startsWith('http')) {
                if (!sourcesMap.has(ann.url)) {
                  sourcesMap.set(ann.url, {
                    url: ann.url,
                    title: typeof ann.title === 'string' && ann.title ? ann.title : extractSafeDomain(ann.url),
                    domain: extractSafeDomain(ann.url),
                  });
                }
              }
            }
          }
        }
      }
    }
    const sources = Array.from(sourcesMap.values());

    // Extract section bullets cleanly for side-by-side facts vs uncertainties
    const extractBullets = (headingRegex: RegExp) => {
      const m = text.match(headingRegex);
      if (!m) return [];
      return m[1]
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*•\d.]+\s*/, '').trim())
        .filter((l) => l.length > 8)
        .slice(0, 8);
    };
    const confirmedFacts = extractBullets(/##\s*Verified Findings\s*([\s\S]*?)(?=##|$)/i);
    const uncertainties = extractBullets(/##\s*Uncertainties[\s\S]*?\n([\s\S]*?)(?=##|$)/i);

    const now = new Date().toISOString();
    const docId = `doc-${crypto.randomUUID().slice(0, 8)}`;
    const reportId = `res-${crypto.randomUUID().slice(0, 8)}`;
    const title = parsed.data.query.slice(0, 90).trim();

    const store = loadStore();
    const doc: DocumentItem = {
      id: docId,
      ownerId,
      title: `Research: ${title}`,
      sourceType: 'research',
      mimeType: 'text/markdown',
      sizeBytes: Buffer.byteLength(text, 'utf8'),
      contentText: `${text}\n\n## Sources\n${sources.map((s) => `- ${s.title}: ${s.url}`).join('\n')}`,
      sha256: sha256Hex(text),
      pdfExportReady: true,
      createdAt: now,
      updatedAt: now,
    };
    store.documents[docId] = doc;

    const report: ResearchReport = {
      id: reportId,
      ownerId,
      query: parsed.data.query,
      title,
      reportMarkdown: text,
      confirmedFacts,
      uncertainties,
      sources,
      modelUsed: result.modelUsed,
      routeReason: result.routeReason,
      documentId: docId,
      createdAt: now,
    };
    store.researchReports[reportId] = report;
    persistStore();

    appendAudit({
      ownerId,
      action: 'research.complete',
      actor: ownerId,
      provider: result.modelUsed,
      outcome: 'succeeded',
      detail: `Generated research report "${title.slice(0, 60)}" with ${sources.length} cited source(s).`,
      evidence: reportId,
    });

    res.status(201).json({ report, document: doc });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

// ---------------------------------------------------------------------------
// Project Build Workspace (Scaffold + Structural Validation)
// ---------------------------------------------------------------------------
function validateProjectFiles(files: Array<{ path: string; language: string; content: string }>): ProjectValidationCheck[] {
  const checks: ProjectValidationCheck[] = [];
  checks.push({
    name: 'File structure',
    status: files.length >= 2 ? 'passed' : 'warning',
    detail: `${files.length} file(s) generated.`,
  });

  const hasEmpty = files.some((f) => !f.content.trim());
  checks.push({
    name: 'Non-empty artifacts',
    status: hasEmpty ? 'failed' : 'passed',
    detail: hasEmpty ? 'One or more generated files are empty.' : 'All generated files contain content.',
  });

  let jsonError = '';
  for (const file of files) {
    if (file.path.endsWith('.json')) {
      try {
        JSON.parse(file.content);
      } catch (e) {
        jsonError = `${file.path}: ${e instanceof Error ? e.message : 'Invalid JSON'}`;
      }
    }
  }
  checks.push({
    name: 'JSON syntax validation',
    status: jsonError ? 'failed' : 'passed',
    detail: jsonError || 'All JSON files parsed cleanly.',
  });

  const braceIssues = files
    .filter((f) => /\.(ts|tsx|js|jsx|css)$/.test(f.path))
    .filter((f) => {
      const open = (f.content.match(/\{/g) || []).length;
      const close = (f.content.match(/\}/g) || []).length;
      return open !== close;
    })
    .map((f) => f.path);

  checks.push({
    name: 'Delimiter balance (TS/JS/CSS)',
    status: braceIssues.length > 0 ? 'warning' : 'passed',
    detail: braceIssues.length > 0 ? `Check brace balance in: ${braceIssues.join(', ')}` : 'Curly braces balanced across code files.',
  });

  return checks;
}

app.get('/api/projects', (req, res) => {
  const store = loadStore();
  const projects = Object.values(store.projects)
    .filter((p) => p.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({
    projects,
    toolchains: [
      { name: 'TypeScript / React / Vite', status: 'available', note: 'Supported and verified in this workspace.' },
      { name: 'Node.js / Express API', status: 'available', note: 'Supported in server runtime.' },
      { name: 'HTML / CSS / JSON / Markdown', status: 'available', note: 'Supported with syntax validation.' },
      { name: 'Android Gradle APK / AAB', status: 'unavailable', note: 'Requires external Android SDK build host.' },
      { name: 'Rust / Go / Docker Compose', status: 'unavailable', note: 'Not installed in this runtime environment.' },
    ],
  });
});

app.post('/api/projects/generate', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      name: z.string().min(2).max(80),
      description: z.string().min(6).max(2000),
      stack: z.string().min(2).max(160).optional(),
      platforms: z.array(z.string().max(48)).max(12).optional(),
      languages: z.array(z.string().max(32)).max(12).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a project name and clear description.' });
    return;
  }

  const platforms = parsed.data.platforms?.filter(Boolean) || [];
  const languages = parsed.data.languages?.filter(Boolean) || [];
  const resolvedStack =
    parsed.data.stack?.trim() ||
    [platforms.join(', '), languages.join(', ')].filter(Boolean).join(' · ') ||
    'TypeScript + React + Tailwind';

  try {
    const result = await runInteraction({
      taskCategory: 'coding',
      systemInstruction:
        'Generate a clean, working multi-platform starter project with 4 to 8 complete files tailored to the requested target platforms and programming languages (no placeholders or TODO stubs). Include a clear README.md with build/run steps for each selected platform. Return valid JSON matching the schema.',
      input: [
        `Project name: ${parsed.data.name}`,
        `Stack summary: ${resolvedStack}`,
        platforms.length ? `Target platforms: ${platforms.join(', ')}` : '',
        languages.length ? `Languages: ${languages.join(', ')}` : '',
        `Requirements: ${parsed.data.description}`,
      ]
        .filter(Boolean)
        .join('\n'),
      responseFormat: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  language: { type: 'string' },
                  content: { type: 'string' },
                },
                required: ['path', 'language', 'content'],
              },
            },
          },
          required: ['files'],
        },
      },
    });
    const payload = JSON.parse(result.interaction.output_text?.trim() || '{}') as {
      files?: Array<{ path: string; language: string; content: string }>;
    };
    const files = Array.isArray(payload.files) ? payload.files.slice(0, 12) : [];
    if (files.length === 0) {
      res.status(502).json({ error: 'Model returned no project files.' });
      return;
    }

    const now = new Date().toISOString();
    const id = `prj-${crypto.randomUUID().slice(0, 8)}`;
    const project: SoftwareProject = {
      id,
      ownerId: req.auth!.ownerId,
      name: parsed.data.name.trim(),
      description: parsed.data.description.trim(),
      stack: resolvedStack,
      platforms,
      languages,
      files,
      validationChecks: validateProjectFiles(files),
      modelUsed: result.modelUsed,
      createdAt: now,
      updatedAt: now,
    };

    const store = loadStore();
    store.projects[id] = project;
    persistStore();

    appendAudit({
      ownerId: req.auth!.ownerId,
      action: 'project.generate',
      actor: req.auth!.ownerId,
      provider: result.modelUsed,
      outcome: 'succeeded',
      detail: `Generated "${project.name}" (${files.length} files, ${resolvedStack}).`,
      evidence: id,
    });

    res.status(201).json({ project });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

app.get('/api/projects/:id/download-zip', async (req, res) => {
  const store = loadStore();
  const project = store.projects[req.params.id];
  if (!project || project.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  try {
    const zipBuffer = await buildProjectZip(project.name, project.files);
    const safeName = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-project';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.zip"`);
    res.setHeader('Content-Length', String(zipBuffer.byteLength));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'ZIP export failed.' });
  }
});

app.get('/api/android-companion/download', async (req, res) => {
  try {
    const appName = req.auth!.user.preferences.assistantName || 'Rare';
    const webUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const zipBuffer = await buildAndroidCompanionZip(appName, webUrl);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="RareAndroid.zip"');
    res.setHeader('Content-Length', String(zipBuffer.byteLength));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not build Android companion ZIP.' });
  }
});

app.patch('/api/projects/:id/files', (req, res) => {
  const store = loadStore();
  const project = store.projects[req.params.id];
  if (!project || project.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const parsed = z.object({ path: z.string(), content: z.string() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid file update payload.' });
    return;
  }
  const target = project.files.find((f) => f.path === parsed.data.path);
  if (!target) {
    res.status(404).json({ error: 'File not found in project.' });
    return;
  }
  target.content = parsed.data.content;
  project.validationChecks = validateProjectFiles(project.files);
  project.updatedAt = new Date().toISOString();
  persistStore();
  res.json({ project });
});

app.get('/api/projects/:id/package/android', async (req, res) => {
  const store = loadStore();
  const project = store.projects[req.params.id];
  if (!project || project.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  try {
    const zipBuffer = await buildProjectAndroidApkPackageZip(project.name, project.files);
    const safeName = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-app';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}-android-apk-project.zip"`);
    res.setHeader('Content-Length', String(zipBuffer.byteLength));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not build Android APK package.' });
  }
});

app.get('/api/projects/:id/package/windows', async (req, res) => {
  const store = loadStore();
  const project = store.projects[req.params.id];
  if (!project || project.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  try {
    const zipBuffer = await buildProjectWindowsExePackageZip(project.name, project.files, {
      description: project.description,
    });
    const safeName = project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-app';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}-windows-exe-project.zip"`);
    res.setHeader('Content-Length', String(zipBuffer.byteLength));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not build Windows EXE package.' });
  }
});

app.get('/api/desktop-companion/download', async (req, res) => {
  try {
    const appName = req.auth!.user.preferences.assistantName || 'Rare';
    const webUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const zipBuffer = await buildProjectWindowsExePackageZip(appName, [], {
      hostedUrl: webUrl,
      description: `${appName} standalone Windows Desktop (.exe) wrapper.`,
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="RareDesktop-Windows.zip"');
    res.setHeader('Content-Length', String(zipBuffer.byteLength));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not build Windows desktop package.' });
  }
});

app.post('/api/projects/:id/publish', async (req, res) => {
  const store = loadStore();
  const project = store.projects[req.params.id];
  if (!project || project.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const parsed = z
    .object({
      target: z.enum(['rare-host', 'github', 'vercel']).default('rare-host'),
      repo: z.string().trim().max(120).optional(),
      branch: z.string().trim().max(64).optional(),
      commitMessage: z.string().trim().max(140).optional(),
      deploymentId: z.string().trim().max(100).optional(),
      vercelProjectName: z.string().trim().max(100).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select rare-host, github, or vercel and supply valid target fields.' });
    return;
  }

  const ownerId = req.auth!.ownerId;

  // Built-in instant publishing directly on Rare (no Vercel or GitHub required!)
  if (parsed.data.target === 'rare-host') {
    const baseSlug =
      project.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'app';
    const slug = project.publishedSlug || `${baseSlug}-${project.id.slice(-6)}`;
    const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const liveUrl = `${baseUrl.replace(/\/+$/, '')}/published/${slug}/`;
    const now = new Date().toISOString();
    project.publishedSlug = slug;
    project.publishedUrl = liveUrl;
    project.publishedAt = now;
    project.publishTarget = 'rare-host';
    project.publishVersion = (project.publishVersion || 0) + 1;
    project.updatedAt = now;
    persistStore();
    appendAudit({
      ownerId,
      action: 'project.publish.rare_host',
      actor: ownerId,
      outcome: 'succeeded',
      detail: `Published "${project.name}" v${project.publishVersion} live at ${liveUrl}.`,
      evidence: project.id,
    });
    res.json({
      ok: true,
      target: 'rare-host',
      project,
      url: liveUrl,
      summary: `Published live (v${project.publishVersion}) at ${liveUrl} — no Vercel or GitHub needed.`,
    });
    return;
  }

  const plugins = listPluginsForOwner(ownerId);
  const plugin = plugins.find((p) => p.id === parsed.data.target);
  if (!plugin || !plugin.connected) {
    res.status(409).json({
      error: `${parsed.data.target === 'github' ? 'GitHub' : 'Vercel'} is not connected yet. Use Publish Live directly on Rare, or connect ${parsed.data.target === 'github' ? 'GitHub' : 'Vercel'} in Plugins & Connectors.`,
      needsPlugin: true,
      pluginId: parsed.data.target,
    });
    return;
  }

  if (parsed.data.target === 'github') {
    const repo = (parsed.data.repo || '').trim();
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      res.status(400).json({ error: 'Provide an existing GitHub repository in owner/name format.' });
      return;
    }
    const branch = parsed.data.branch || 'main';
    const message = parsed.data.commitMessage || `Publish ${project.name} from Rare`;
    const pushed: string[] = [];
    const failed: Array<{ path: string; error: string }> = [];
    for (const file of project.files.slice(0, 12)) {
      const cleanPath = file.path.replace(/^\/+/, '').replace(/\.\./g, '_');
      const result = await executePluginAction(ownerId, 'github', 'create_or_update_file', {
        repo,
        path: cleanPath,
        message,
        content: file.content,
        branch,
      });
      if (result.ok) {
        pushed.push(cleanPath);
      } else {
        failed.push({ path: cleanPath, error: result.error || 'Commit failed' });
      }
    }
    appendAudit({
      ownerId,
      action: 'project.publish.github',
      actor: ownerId,
      provider: 'github',
      outcome: failed.length === 0 ? 'succeeded' : pushed.length > 0 ? 'paused' : 'failed',
      detail: `Pushed ${pushed.length}/${project.files.length} file(s) of "${project.name}" to ${repo}@${branch}.`,
      evidence: project.id,
    });
    res.json({
      ok: pushed.length > 0 && failed.length === 0,
      target: 'github',
      summary:
        failed.length === 0
          ? `Published ${pushed.length} file(s) to https://github.com/${repo} (${branch}).`
          : `Pushed ${pushed.length} file(s), ${failed.length} failed (${failed[0]?.error}).`,
      pushedFiles: pushed,
      failedFiles: failed,
      url: `https://github.com/${repo}`,
    });
    return;
  }

  // Vercel real deployment inspection or redeploy
  if (parsed.data.deploymentId && parsed.data.vercelProjectName) {
    const out = await executePluginAction(ownerId, 'vercel', 'redeploy', {
      deploymentId: parsed.data.deploymentId,
      name: parsed.data.vercelProjectName,
    });
    if (!out.ok) {
      res.status(502).json({ error: out.error || 'Vercel redeploy failed.' });
      return;
    }
    res.json({ ok: true, target: 'vercel', summary: out.summary, data: out.data });
    return;
  }

  const out = await executePluginAction(ownerId, 'vercel', 'list_deployments', {});
  if (!out.ok) {
    res.status(502).json({ error: out.error || 'Could not query Vercel deployments.' });
    return;
  }
  res.json({
    ok: true,
    target: 'vercel',
    summary: out.summary,
    data: out.data,
    note: 'Push the project to a connected GitHub repo linked to Vercel for automatic builds, or provide a Deployment ID + Project Name to trigger a redeploy.',
  });
});

// ---------------------------------------------------------------------------
// Native Android Companion Pairing Queue (Owner-Scoped, ZeroTap-style)
// ---------------------------------------------------------------------------
interface CompanionActionItem {
  id: string;
  type: 'open_app' | 'tap_label' | 'tap_xy' | 'swipe' | 'type_text' | 'global_action' | 'inspect_screen';
  target: string;
  value?: string;
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  status: 'pending' | 'dispatched' | 'succeeded' | 'failed';
  detail?: string;
  createdAt: string;
  completedAt?: string;
}

const companionStateByOwner = new Map<
  string,
  {
    queue: CompanionActionItem[];
    lastSeenAt: string | null;
    lastScreenState: Record<string, unknown> | null;
  }
>();

function getCompanionState(ownerId: string) {
  let state = companionStateByOwner.get(ownerId);
  if (!state) {
    state = { queue: [], lastSeenAt: null, lastScreenState: null };
    companionStateByOwner.set(ownerId, state);
  }
  return state;
}

app.get('/api/companion/status', (req, res) => {
  const state = getCompanionState(req.auth!.ownerId);
  const lastSeenMs = state.lastSeenAt ? Date.now() - Date.parse(state.lastSeenAt) : Infinity;
  res.json({
    pairedOnline: lastSeenMs < 20_000,
    lastSeenAt: state.lastSeenAt,
    queue: state.queue.slice(-20).reverse(),
    lastScreenState: state.lastScreenState,
  });
});

app.post('/api/companion/queue', (req, res) => {
  const parsed = z
    .object({
      type: z.enum(['open_app', 'tap_label', 'tap_xy', 'swipe', 'type_text', 'global_action', 'inspect_screen']),
      target: z.string().trim().max(120).default(''),
      value: z.string().max(400).optional(),
      x: z.number().min(0).max(4000).optional(),
      y: z.number().min(0).max(6000).optional(),
      x2: z.number().min(0).max(4000).optional(),
      y2: z.number().min(0).max(6000).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid companion action payload.' });
    return;
  }
  const state = getCompanionState(req.auth!.ownerId);
  const item: CompanionActionItem = {
    id: `cmp-${crypto.randomUUID().slice(0, 8)}`,
    ...parsed.data,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  state.queue.push(item);
  if (state.queue.length > 50) state.queue.splice(0, state.queue.length - 50);
  res.status(201).json({ action: item, queue: state.queue.slice(-20).reverse() });
});

app.get('/api/companion/next-action', (req, res) => {
  const state = getCompanionState(req.auth!.ownerId);
  state.lastSeenAt = new Date().toISOString();
  const next = state.queue.find((a) => a.status === 'pending') || null;
  if (next) next.status = 'dispatched';
  res.json({ action: next });
});

app.post('/api/companion/report', (req, res) => {
  const parsed = z
    .object({
      actionId: z.string().max(64).optional(),
      ok: z.boolean(),
      detail: z.string().max(400).default(''),
      screenState: z.record(z.string(), z.unknown()).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid companion report payload.' });
    return;
  }
  const state = getCompanionState(req.auth!.ownerId);
  state.lastSeenAt = new Date().toISOString();
  if (parsed.data.screenState) state.lastScreenState = parsed.data.screenState;
  if (parsed.data.actionId) {
    const item = state.queue.find((a) => a.id === parsed.data.actionId);
    if (item) {
      item.status = parsed.data.ok ? 'succeeded' : 'failed';
      item.detail = parsed.data.detail;
      item.completedAt = state.lastSeenAt;
    }
  }
  res.json({ ok: true });
});

app.delete('/api/companion/queue', (req, res) => {
  const state = getCompanionState(req.auth!.ownerId);
  state.queue = [];
  res.json({ ok: true, queue: [] });
});

// ---------------------------------------------------------------------------
// Self-Build Proposal, Live Codebase Inspection, Apply & Rollback Workflow
// ---------------------------------------------------------------------------
app.get('/api/self-build', (req, res) => {
  const store = loadStore();
  const proposals = Object.values(store.proposals)
    .filter((p) => p.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ proposals });
});

app.get('/api/self-build/codebase', (_req, res) => {
  const files = scanCodebaseFiles(160);
  res.json({ files, count: files.length, scannedAt: new Date().toISOString() });
});

app.post('/api/self-build/propose', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      gapIdentified: z.string().min(6).max(1200),
      modelId: z.string().max(120).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Describe the capability gap to propose an update for.' });
    return;
  }

  try {
    const built = await generateCodebaseAwareProposal({
      ownerId: req.auth!.ownerId,
      gapIdentified: parsed.data.gapIdentified,
      preferredModelId: parsed.data.modelId || req.auth!.user.preferences.defaultModelId,
    });
    const store = loadStore();
    store.proposals[built.proposal.id] = built.proposal;
    persistStore();

    appendAudit({
      ownerId: req.auth!.ownerId,
      action: 'self_build.propose',
      actor: req.auth!.ownerId,
      provider: built.modelUsed,
      outcome: 'succeeded',
      detail: `Created codebase-aware proposal "${built.proposal.title}" on ${built.proposal.branchName} (${built.filesInspected.length} live files inspected, ${built.stagedFiles.length} staged).`,
      evidence: built.proposal.id,
    });

    res.status(201).json({
      proposal: built.proposal,
      validation: built.validation,
      filesInspected: built.filesInspected,
      stagedFileCount: built.stagedFiles.length,
      modelUsed: built.modelUsed,
    });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

app.post('/api/self-build/:id/apply', async (req, res) => {
  const store = loadStore();
  const proposal = store.proposals[req.params.id];
  if (!proposal || proposal.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Proposal not found.' });
    return;
  }
  const outcome = await applyStagedProposalWithSafety(proposal.id);
  if (outcome.ok) invalidateSelfAwarenessCache();
  proposal.status = outcome.ok ? 'approved' : outcome.rolledBack ? 'rolled_back' : proposal.status;
  proposal.reviewNote = outcome.message;
  proposal.updatedAt = new Date().toISOString();
  persistStore();

  appendAudit({
    ownerId: req.auth!.ownerId,
    action: outcome.ok ? 'self_build.apply' : 'self_build.apply_reverted',
    actor: req.auth!.ownerId,
    outcome: outcome.ok ? 'succeeded' : 'failed',
    detail: outcome.message,
    evidence: proposal.id,
  });

  res.status(outcome.ok ? 200 : 409).json({ proposal, ...outcome });
});

app.post('/api/self-build/:id/rollback', (req, res) => {
  const store = loadStore();
  const proposal = store.proposals[req.params.id];
  if (!proposal || proposal.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Proposal not found.' });
    return;
  }
  const outcome = rollbackProposalSnapshot(proposal.id);
  if (outcome.ok) {
    proposal.status = 'rolled_back';
    invalidateSelfAwarenessCache();
  }
  proposal.reviewNote = outcome.message;
  proposal.updatedAt = new Date().toISOString();
  persistStore();

  appendAudit({
    ownerId: req.auth!.ownerId,
    action: 'self_build.rollback',
    actor: req.auth!.ownerId,
    outcome: outcome.ok ? 'succeeded' : 'failed',
    detail: outcome.message,
    evidence: proposal.id,
  });

  res.status(outcome.ok ? 200 : 409).json({ proposal, ...outcome });
});

// ---------------------------------------------------------------------------
// Dynamic Self-Awareness, Diagnostics & Autonomous Auto-Repair
// ---------------------------------------------------------------------------
app.get('/api/self-awareness/snapshot', (req, res) => {
  const snapshot = buildSelfAwarenessSnapshot(req.auth!.ownerId, app);
  res.json({ snapshot });
});

app.get('/api/self-awareness/diagnostics', async (req, res) => {
  const issues = detectHealthIssues(req.auth!.ownerId);
  const deep = String(req.query.deep || '') === 'true';
  let typeCheck: { ok: boolean; errors: string[] } | undefined;
  if (deep) {
    typeCheck = await runTypeCheckDiagnostic();
    if (!typeCheck.ok) {
      issues.unshift({
        id: 'tsc-errors',
        severity: 'critical',
        category: 'type_error',
        title: `TypeScript check reported ${typeCheck.errors.length} issue(s)`,
        detail: typeCheck.errors.slice(0, 6).join(' | '),
        autoRepairable: false,
        recommendedAction: 'Draft a Self-Build repair proposal from these diagnostics.',
        detectedAt: new Date().toISOString(),
      });
    }
  }
  res.json({ issues, typeCheck, checkedAt: new Date().toISOString() });
});

app.post('/api/self-awareness/repair', async (req, res) => {
  const parsed = z
    .object({
      issueId: z.string().max(120).optional(),
      proposeCodeFix: z.boolean().optional(),
      clearErrors: z.boolean().optional(),
    })
    .safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid repair request.' });
    return;
  }
  const ownerId = req.auth!.ownerId;
  if (parsed.data.clearErrors) {
    clearRuntimeErrors();
  }
  const result = await autoRepairRuntimeIssues(ownerId, parsed.data.issueId);
  let proposal: SelfBuildProposal | undefined;

  if (parsed.data.proposeCodeFix && result.needsCodeRepair.length > 0) {
    const gap = `Auto-diagnose and repair detected system issues: ${result.needsCodeRepair
      .slice(0, 4)
      .map((i) => `[${i.category}] ${i.title}: ${i.detail}`)
      .join(' ; ')}`;
    try {
      const generated = await generateCodebaseAwareProposal({
        ownerId,
        gapIdentified: gap,
      });
      const store = loadStore();
      store.proposals[generated.proposal.id] = generated.proposal;
      persistStore();
      proposal = generated.proposal;
    } catch {
      // Keep runtime repair response intact even if code proposal generation fails
    }
  }

  appendAudit({
    ownerId,
    action: 'self_awareness.repair',
    actor: ownerId,
    outcome: 'succeeded',
    detail: `Auto-repaired ${result.repaired.length} issue(s); ${result.remaining.length} remaining${proposal ? `; drafted proposal ${proposal.id}` : ''}.`,
  });

  res.json({
    ok: true,
    ...result,
    proposal,
  });
});

// ---------------------------------------------------------------------------
// Built-in Sandboxed Public Hosting for Published Projects (no Vercel needed)
// ---------------------------------------------------------------------------
function guessHostedMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html' || ext === '.htm') return 'text/html; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.js' || ext === '.mjs') return 'application/javascript; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.txt' || ext === '.md') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function servePublishedProject(slug: string, reqPath: string, res: Response): void {
  const store = loadStore();
  const project = Object.values(store.projects).find((p) => p.publishedSlug === slug);
  if (!project) {
    res.status(404).type('text/plain').send('Published app not found.');
    return;
  }
  const cleanRel = (reqPath || '').replace(/^\/+/, '').replace(/\.\./g, '');
  const targetRel = cleanRel || 'index.html';
  const match =
    project.files.find((f) => f.path.replace(/^\/+/, '').toLowerCase() === targetRel.toLowerCase()) ||
    (!cleanRel ? project.files.find((f) => /(^|\/)index\.html$/i.test(f.path)) : undefined);

  // Strict opaque-origin sandbox CSP prevents untrusted published code from accessing Rare cookies or APIs
  res.setHeader(
    'Content-Security-Policy',
    'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads'
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (match) {
    res.setHeader('Content-Type', guessHostedMime(match.path));
    res.send(match.content);
    return;
  }
  if (!cleanRel) {
    const safeTitle = project.name.replace(/[<>&"]/g, '');
    const list = project.files
      .map((f) => `<li><code>${f.path.replace(/[<>&"]/g, '')}</code></li>`)
      .join('');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><style>body{font-family:system-ui,sans-serif;margin:2rem;background:#0b1020;color:#eef2ff}code{background:rgba(255,255,255,.1);padding:2px 6px;border-radius:4px}</style></head><body><h1>${safeTitle}</h1><p>Published live from Rare (v${project.publishVersion || 1}). Files in this project:</p><ul>${list}</ul></body></html>`
    );
    return;
  }
  res.status(404).type('text/plain').send('File not found in published app.');
}

app.get('/published/:slug', (req, res) => {
  servePublishedProject(String(req.params.slug), '', res);
});

app.get('/published/:slug/*splat', (req, res) => {
  const splat = (req.params as { splat?: string | string[] }).splat;
  const rel = Array.isArray(splat) ? splat.join('/') : String(splat || '');
  servePublishedProject(String(req.params.slug), rel, res);
});

app.patch('/api/self-build/:id', (req, res) => {
  const store = loadStore();
  const proposal = store.proposals[req.params.id];
  if (!proposal || proposal.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Proposal not found.' });
    return;
  }
  const parsed = z
    .object({
      status: z.enum(['draft', 'reviewed', 'approved', 'rolled_back', 'rejected']),
      reviewNote: z.string().max(400).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid proposal status update.' });
    return;
  }
  proposal.status = parsed.data.status;
  if (parsed.data.reviewNote) proposal.reviewNote = parsed.data.reviewNote;
  proposal.updatedAt = new Date().toISOString();
  persistStore();

  appendAudit({
    ownerId: req.auth!.ownerId,
    action: `self_build.${proposal.status}`,
    actor: req.auth!.ownerId,
    outcome: proposal.status === 'rejected' ? 'cancelled' : 'succeeded',
    detail: `Proposal ${proposal.id} (${proposal.branchName}) marked ${proposal.status}.`,
  });

  res.json({ proposal });
});

// ---------------------------------------------------------------------------
// Rare Studio (NotebookLM, Podcast TTS, Quiz, Slides PPTX, Graphics SVG, Video Flow)
// ---------------------------------------------------------------------------
app.get('/api/studio', (req, res) => {
  const store = loadStore();
  const artifacts = Object.values(store.studioArtifacts || {})
    .filter((a) => a.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ artifacts });
});

app.post('/api/studio/generate', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      type: z.enum(['notebook_guide', 'podcast_overview', 'quiz_flashcards', 'slides_deck', 'graphic_canvas', 'video_storyboard']),
      title: z.string().max(120).optional(),
      prompt: z.string().min(3).max(4000),
      sourceDocumentIds: z.array(z.string()).max(6).optional(),
      palette: z.enum(['blue', 'purple', 'red', 'green', 'yellow']).optional(),
      modelId: z.string().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Provide a clear Studio prompt.' });
    return;
  }
  try {
    const artifact = await generateStudioArtifact({
      ownerId: req.auth!.ownerId,
      type: parsed.data.type,
      title: parsed.data.title,
      prompt: parsed.data.prompt,
      sourceDocumentIds: parsed.data.sourceDocumentIds,
      palette: parsed.data.palette,
      modelId: parsed.data.modelId,
    });
    appendAudit({
      ownerId: req.auth!.ownerId,
      action: `studio.${artifact.type}`,
      actor: req.auth!.ownerId,
      provider: artifact.modelUsed,
      outcome: 'succeeded',
      detail: `Created Studio artifact "${artifact.title}".`,
      evidence: artifact.id,
    });
    res.status(201).json({ artifact });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

app.get('/api/studio/:id/export-pptx', async (req, res) => {
  const store = loadStore();
  const artifact = store.studioArtifacts?.[req.params.id];
  if (!artifact || artifact.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Studio artifact not found.' });
    return;
  }
  try {
    const slides =
      artifact.slides && artifact.slides.length > 0
        ? artifact.slides
        : buildSlidesFromText(artifact.title, artifact.contentMarkdown);
    const buffer = await generatePptxBuffer({
      title: artifact.title,
      subtitle: 'Created with Rare Studio',
      slides,
    });
    const safeName = artifact.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-slides';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.pptx"`);
    res.setHeader('Content-Length', String(buffer.byteLength));
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'PPTX generation failed.' });
  }
});

app.post('/api/studio/generate-image', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      title: z.string().max(120).optional(),
      prompt: z.string().min(3).max(600),
      width: z.number().min(512).max(1280).optional(),
      height: z.number().min(512).max(1280).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Describe the image you want to create.' });
    return;
  }
  try {
    const artifact = await generateFreeRasterImage({
      ownerId: req.auth!.ownerId,
      title: parsed.data.title,
      prompt: parsed.data.prompt,
      width: parsed.data.width,
      height: parsed.data.height,
    });
    res.status(201).json({ artifact });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Image generation failed.' });
  }
});

app.get('/api/studio/:id/image', (req, res) => {
  const store = loadStore();
  const artifact = store.studioArtifacts?.[req.params.id];
  if (!artifact || artifact.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Image not found.' });
    return;
  }
  for (const ext of ['.jpg', '.png', '.webp']) {
    const buf = readBinaryDocument(`studio-img-${artifact.id}`, ext);
    if (buf) {
      res.setHeader('Content-Type', ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg');
      res.setHeader('Content-Length', String(buf.byteLength));
      res.send(buf);
      return;
    }
  }
  res.status(404).json({ error: 'Image file missing on disk.' });
});

app.get('/api/studio/:id/audio', (req, res) => {
  const store = loadStore();
  const artifact = store.studioArtifacts?.[req.params.id];
  if (!artifact || artifact.ownerId !== req.auth!.ownerId || !artifact.hasAudio) {
    res.status(404).json({ error: 'Audio track not found.' });
    return;
  }
  const ext = artifact.audioMimeType?.includes('mpeg') ? '.mp3' : artifact.audioMimeType?.includes('ogg') ? '.ogg' : '.wav';
  const buf = readBinaryDocument(`studio-${artifact.id}`, ext);
  if (!buf) {
    res.status(404).json({ error: 'Audio file missing on disk.' });
    return;
  }
  res.setHeader('Content-Type', artifact.audioMimeType || 'audio/wav');
  res.setHeader('Content-Length', String(buf.byteLength));
  res.send(buf);
});

// ---------------------------------------------------------------------------
// Voice Cloning (ElevenLabs API or Custom Local Endpoint when configured)
// ---------------------------------------------------------------------------
app.get('/api/voices', (req, res) => {
  const store = loadStore();
  const voices = Object.values(store.voiceProfiles || {})
    .filter((v) => v.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({
    voices,
    elevenLabsConfigured: Boolean(process.env.ELEVENLABS_API_KEY?.trim()),
    customServerConfigured: Boolean(process.env.CUSTOM_VOICE_CLONE_URL?.trim()),
  });
});

app.post('/api/voices/clone', aiLimiter, voiceSampleUpload.single('sample'), async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';
  if (!name) {
    res.status(400).json({ error: 'Enter a name for this voice.' });
    return;
  }
  if (!req.file || req.file.size < 1024) {
    res.status(400).json({ error: 'Upload or record a clear voice sample.' });
    return;
  }
  const id = `voice-${crypto.randomUUID().slice(0, 8)}`;
  const ext = path.extname(req.file.originalname).toLowerCase() || '.webm';
  saveBinaryDocument(`voice-sample-${id}`, ext, req.file.buffer);
  const now = new Date().toISOString();

  let provider: VoiceCloneProfile['provider'] = 'sample_saved';
  let status: VoiceCloneProfile['status'] = 'awaiting_api_key';
  let remoteVoiceId: string | undefined;
  let note = 'Sample saved locally. Add ELEVENLABS_API_KEY in Settings > Secrets to activate live voice cloning.';

  const elevenKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (elevenKey) {
    try {
      const form = new FormData();
      form.append('name', name);
      form.append(
        'files',
        new Blob([new Uint8Array(req.file.buffer)], { type: req.file.mimetype || 'audio/mpeg' }),
        req.file.originalname || `${id}${ext}`
      );
      const upstream = await fetch('https://api.elevenlabs.io/v1/voices/add', {
        method: 'POST',
        headers: { 'xi-api-key': elevenKey },
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      if (!upstream.ok) {
        const errBody = await upstream.text().catch(() => '');
        status = 'error';
        provider = 'elevenlabs';
        note = `ElevenLabs returned HTTP ${upstream.status}: ${errBody.slice(0, 140)}`;
      } else {
        const data = (await upstream.json()) as { voice_id?: string };
        if (data.voice_id) {
          provider = 'elevenlabs';
          status = 'ready';
          remoteVoiceId = data.voice_id;
          note = 'Voice clone ready via ElevenLabs.';
        }
      }
    } catch (err) {
      status = 'error';
      provider = 'elevenlabs';
      note = err instanceof Error ? err.message : 'ElevenLabs request failed.';
    }
  }

  const profile: VoiceCloneProfile = {
    id,
    ownerId: req.auth!.ownerId,
    name,
    sampleFilename: req.file.originalname || `sample${ext}`,
    mimeType: req.file.mimetype || 'audio/mpeg',
    sizeBytes: req.file.size,
    provider,
    externalVoiceId: remoteVoiceId,
    status,
    note,
    createdAt: now,
  };
  const store = loadStore();
  if (!store.voiceProfiles) store.voiceProfiles = {};
  store.voiceProfiles[id] = profile;
  persistStore();
  res.status(201).json({ voice: profile });
});

app.post('/api/voices/speak', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      voiceId: z.string(),
      text: z.string().min(1).max(1500),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select a voice and enter text to speak.' });
    return;
  }
  const store = loadStore();
  const profile = store.voiceProfiles?.[parsed.data.voiceId];
  if (!profile || profile.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Voice profile not found.' });
    return;
  }
  const elevenKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (!elevenKey || !profile.externalVoiceId || profile.provider !== 'elevenlabs') {
    res.status(400).json({ error: 'Live cloned playback requires ELEVENLABS_API_KEY and a ready cloned voice.' });
    return;
  }
  try {
    const upstream = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(profile.externalVoiceId)}`, {
      method: 'POST',
      headers: {
        'xi-api-key': elevenKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: parsed.data.text,
        model_id: 'eleven_multilingual_v2',
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!upstream.ok) {
      res.status(502).json({ error: `ElevenLabs synthesis returned HTTP ${upstream.status}.` });
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(buf.byteLength));
    res.send(buf);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Cloned speech failed.' });
  }
});

app.delete('/api/voices/:id', (req, res) => {
  const store = loadStore();
  const profile = store.voiceProfiles?.[req.params.id];
  if (!profile || profile.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Voice profile not found.' });
    return;
  }
  delete store.voiceProfiles[req.params.id];
  persistStore();
  res.json({ ok: true });
});

app.patch('/api/studio/:id', (req, res) => {
  const store = loadStore();
  const artifact = store.studioArtifacts?.[req.params.id];
  if (!artifact || artifact.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Studio artifact not found.' });
    return;
  }
  const parsed = z
    .object({
      title: z.string().min(1).max(120).optional(),
      svgMarkup: z.string().max(120_000).optional(),
      contentMarkdown: z.string().max(120_000).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Studio edit payload.' });
    return;
  }
  if (parsed.data.title) artifact.title = parsed.data.title.trim();
  if (parsed.data.svgMarkup !== undefined) artifact.svgMarkup = sanitizeSvgMarkup(parsed.data.svgMarkup);
  if (parsed.data.contentMarkdown !== undefined) artifact.contentMarkdown = parsed.data.contentMarkdown;
  artifact.updatedAt = new Date().toISOString();
  persistStore();
  res.json({ artifact });
});

app.delete('/api/studio/:id', (req, res) => {
  const store = loadStore();
  const artifact = store.studioArtifacts?.[req.params.id];
  if (!artifact || artifact.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Studio artifact not found.' });
    return;
  }
  delete store.studioArtifacts[req.params.id];
  persistStore();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Models Registry, Integrations Catalogue, Audit Log & Gap Matrix
// ---------------------------------------------------------------------------
app.get('/api/models', (_req, res) => {
  res.json({ models: listModels(), routing: getTaskRoutingMatrix() });
});

app.get('/api/models/routing', (_req, res) => {
  res.json({ routing: getTaskRoutingMatrix() });
});

app.post('/api/models/:id/reset-cooldown', (req, res) => {
  const updated = resetModelCooldown(req.params.id);
  if (!updated) {
    res.status(404).json({ error: 'Model not found.' });
    return;
  }
  appendAudit({
    ownerId: req.auth!.ownerId,
    action: 'model.reset_cooldown',
    actor: req.auth!.ownerId,
    provider: updated.id,
    outcome: 'succeeded',
    detail: `Manually reset cooldown / circuit breaker for ${updated.label}.`,
  });
  res.json({ model: updated, models: listModels(), routing: getTaskRoutingMatrix() });
});

app.post('/api/models/:id/health', aiLimiter, async (req, res) => {
  try {
    const model = await checkModelHealth(req.params.id);
    appendAudit({
      ownerId: req.auth!.ownerId,
      action: 'model.health_check',
      actor: req.auth!.ownerId,
      provider: model.id,
      outcome: model.health === 'healthy' ? 'succeeded' : model.health === 'blocked_by_policy' ? 'blocked' : 'failed',
      detail: `Health check for ${model.label}: ${model.health}${model.lastLatencyMs ? ` (${model.lastLatencyMs}ms)` : ''}.`,
    });
    res.json({ model, models: listModels() });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Model not found.' });
  }
});

app.post('/api/models/test-failover', aiLimiter, async (req, res) => {
  const primaryModelId =
    typeof req.body?.primaryModelId === 'string' && req.body.primaryModelId.trim()
      ? req.body.primaryModelId.trim()
      : 'gemini-helium';
  try {
    const result = await simulateFailoverTest(primaryModelId);
    appendAudit({
      ownerId: req.auth!.ownerId,
      action: 'model.failover_test',
      actor: req.auth!.ownerId,
      provider: result.switchedToModel,
      outcome: 'succeeded',
      detail: `Simulated limit on ${result.simulatedLimitModel}; switched to ${result.switchedToModel}.`,
    });
    res.json({ ...result, models: listModels() });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

// ---------------------------------------------------------------------------
// Versioned Update System (Web now, Android APK release pathway ready)
// ---------------------------------------------------------------------------
app.get('/api/updates/status', async (req, res) => {
  const channel: UpdateChannel = req.auth!.user.preferences.updateChannel || 'web-stable';
  const status = await getUpdateStatus(channel, false);
  res.json({ status });
});

app.post('/api/updates/check', async (req, res) => {
  const channel: UpdateChannel = req.auth!.user.preferences.updateChannel || 'web-stable';
  const status = await getUpdateStatus(channel, true);
  appendAudit({
    ownerId: req.auth!.ownerId,
    action: 'update.check',
    actor: req.auth!.ownerId,
    outcome: 'succeeded',
    detail: `Checked ${channel} channel: ${status.statusMessage}`,
  });
  res.json({ status });
});

app.post('/api/updates/channel', async (req, res) => {
  const parsed = z.object({ channel: z.enum(['web-stable', 'web-beta']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose web-stable or web-beta.' });
    return;
  }
  const store = loadStore();
  const userRec = store.users[req.auth!.ownerId];
  if (!userRec) {
    res.status(404).json({ error: 'Profile not found.' });
    return;
  }
  userRec.profile.preferences.updateChannel = parsed.data.channel;
  persistStore();
  const status = await getUpdateStatus(parsed.data.channel, true);
  appendAudit({
    ownerId: req.auth!.ownerId,
    action: 'update.channel_change',
    actor: req.auth!.ownerId,
    outcome: 'succeeded',
    detail: `Switched release channel to ${parsed.data.channel}.`,
  });
  res.json({ status, user: userRec.profile });
});

app.get('/api/integrations', (req, res) => {
  const store = loadStore();
  const connected = new Set(store.userIntegrations[req.auth!.ownerId] || []);
  const integrations = PLATFORM_INTEGRATION_CATALOGUE.map((entry) => ({
    ...entry,
    userConnected: connected.has(entry.id),
  }));
  res.json({ integrations });
});

app.get('/api/audit', (req, res) => {
  const store = loadStore();
  const entries = store.auditLog.filter((e) => e.ownerId === req.auth!.ownerId).slice(0, 120);
  res.json({ entries });
});

app.get('/api/gap-matrix', (_req, res) => {
  const rows: GapMatrixRow[] = [
    {
      area: 'Multi-Model Free Failover',
      requirement: 'Automatic switching across free Gemini & external adapters when a model hits limits or fails.',
      status: 'implemented_and_tested',
      evidence: 'server/modelGateway.ts routes across Gemini Helium, Hydrogen, Flash Lite + optional Groq, OpenRouter :free, Cerebras, SambaNova, Hugging Face, Ollama, Samosa AI. Paid routes locked off.',
      remainingAction: 'Add optional external provider API keys in Settings > Secrets to activate non-Gemini free routes.',
    },
    {
      area: 'Audio Transcription (Chat & Docs)',
      requirement: 'Record voice messages or upload audio files to transcribe directly into text or saved Documents.',
      status: 'implemented_and_tested',
      evidence: '/api/audio/transcribe & /api/documents/transcribe powered by gemini-3.5-transcribe (v1beta).',
      remainingAction: 'Very long multi-hour recordings should be split into chunks.',
    },
    {
      area: 'Interactive Live Voice Call',
      requirement: 'Two-way phone-call-style spoken interaction with live transcript and interruption handling.',
      status: 'implemented_and_tested',
      evidence: '/api/live/voice WebSocket bridge connecting browser 16kHz/24kHz PCM audio to gemini-4-live.',
      remainingAction: 'Background call-keep-alive while locked requires future native Android foreground service.',
    },
    {
      area: 'Custom Assistant & User Name Memory',
      requirement: 'User can rename the assistant and tell it what to call them permanently.',
      status: 'implemented_and_tested',
      evidence: 'Saved in user profile preferences via chat natural-language detection or /api/profile/preferences.',
      remainingAction: 'None for web workspace.',
    },
    {
      area: 'Versioned Update System',
      requirement: 'Release channels, SHA-256 checksum, changelog, remote manifest check ready for future APK.',
      status: 'implemented_and_tested',
      evidence: '/api/updates/status, /api/updates/check, /api/updates/channel with SSRF-safe UPDATE_MANIFEST_URL.',
      remainingAction: 'Host signed APK binary + update manifest JSON when Android companion build begins.',
    },
    {
      area: 'Durable Task Orchestrator',
      requirement: 'Persist objective, plan, steps, observations, retries, pause/resume/cancel, and idempotency.',
      status: 'implemented_and_tested',
      evidence: 'Atomic server JSON store + orchestrator endpoints (/api/tasks/*). Survives page reload and server restart.',
      remainingAction: 'Swap file store repository to PostgreSQL/Supabase when owner database URL is supplied.',
    },
    {
      area: 'Visible Tap Feedback',
      requirement: 'Configurable coordinate tap marker and touch ripple during action execution.',
      status: 'implemented_and_tested',
      evidence: 'Rendered live inside Device Sandbox Canvas with toggle, color, size, and timestamped coordinate log.',
      remainingAction: 'Bind markers to Android AccessibilityNodeInfo bounds inside the native Android companion app.',
    },
    {
      area: 'Chat & Streaming Assistant',
      requirement: 'SSE streaming, interruption/cancel button, multi-turn context, model switch notice, and action-to-task handoff.',
      status: 'implemented_and_tested',
      evidence: '/api/chat/stream backed by multi-model failover gateway (store: false).',
      remainingAction: 'None for web workspace core.',
    },
    {
      area: 'Wake Phrase (In-Tab)',
      requirement: 'Optional browser wake phrase listener with explicit privacy toggle.',
      status: 'web_sandbox_only',
      evidence: 'Uses browser Web Speech API while active tab holds microphone permission.',
      remainingAction: 'Always-on background wake word requires native Android foreground service / hardware DSP.',
    },
    {
      area: 'Documents & PDF Conversion',
      requirement: 'Upload files, transcribe audio, SSRF-safe URL import, summarize/extract, create, and export real PDF.',
      status: 'implemented_and_tested',
      evidence: '/api/documents/* with multer uploads, transcription, url_context import, and pdf-lib PDF export.',
      remainingAction: 'Add DOCX/XLSX binary parsers if required beyond text/HTML/Markdown/PDF/image/audio.',
    },
    {
      area: 'Grounded Research',
      requirement: 'Source-backed web search separating verified facts from uncertainties with real citations.',
      status: 'implemented_and_tested',
      evidence: '/api/research uses Gemini google_search grounding and extracts url_citation annotations.',
      remainingAction: 'None for public web research.',
    },
    {
      area: 'Project Build',
      requirement: 'Generate multi-file projects with honest toolchain status and syntax validation.',
      status: 'implemented_and_tested',
      evidence: '/api/projects/generate creates editable files and runs JSON/delimiter structural checks.',
      remainingAction: 'Native Android Gradle APK/AAB builds require a dedicated CI or Android SDK runner.',
    },
    {
      area: 'Self-Build Safeguards',
      requirement: 'Isolated branch proposals, risk review, approve/rollback gate, audit log.',
      status: 'implemented_and_tested',
      evidence: '/api/self-build/* stores draft proposals without mutating live production code.',
      remainingAction: 'Connect authorized GitHub App PR creation when repository credentials are supplied.',
    },
    {
      area: 'Third-Party Integrations',
      requirement: 'Shared catalogue with honest 6-stage verification and per-user OAuth isolation.',
      status: 'blocked_owner_credential',
      evidence: 'Google Workspace, TickTick, Todoist, Notion, Slack, Telegram, Discord truthfully marked Listed / Not Connected.',
      remainingAction: 'Owner must audit existing app registrations and supply OAuth client credentials before enabling.',
    },
    {
      area: 'Task-Aware Smart Model Routing',
      requirement: 'Automatically assign Hydrogen/Helium to coding, Transcribe to audio, TTS to podcasts, and skip long cooldowns immediately.',
      status: 'implemented_and_tested',
      evidence: 'TASK_ROUTING_PRIORITY + parseCooldownDurationMs (detects 5h/daily/retry-after limits) + /api/models/routing & reset cooldown.',
      remainingAction: 'Add optional free API keys (Groq, OpenRouter, Cerebras, SambaNova, HF) to expand total quota pool.',
    },
    {
      area: 'Rare Studio (Docs, Audio, Slides, Graphics, Video)',
      requirement: 'Study guides, TTS audio overviews, quizzes, real downloadable .pptx slide decks, editable SVG graphics, free raster AI images, and video storyboards.',
      status: 'implemented_and_tested',
      evidence: '/api/studio/* with pptxgenjs real OOXML export, sanitized SVG graphic generator, keyless Pollinations.ai raster images, and gemini-3.8-flash-lite-tts audio.',
      remainingAction: 'Direct MP4 video rendering and music generation require optional external/paid API keys.',
    },
    {
      area: 'Offline Mode & Device Controls',
      requirement: 'Installable PWA shell, offline document read mirror, and expanded device controls sandbox (Wi-Fi, Bluetooth, Mobile Data, Airplane Mode, Location, Hotspot, Torch, Battery Saver, Rotate, NFC, Ringer, Volume, DND).',
      status: 'web_sandbox_only',
      evidence: 'manifest.json, sw.js, localStorage mirror, and expanded Device Sandbox controls.',
      remainingAction: 'Hardware toggles on a phone run via the RareAndroid Kotlin companion project (downloadable as ZIP).',
    },
    {
      area: 'Universal Link Reader & Media Limits',
      requirement: 'Read public web pages, Telegram public previews, YouTube metadata, and download direct public media URLs up to 200 MB audio/video transcription.',
      status: 'implemented_and_tested',
      evidence: '/api/links/read, /api/documents/transcribe-url, /api/media/download with SSRF protection and Office/archive extraction (100 MB docs).',
      remainingAction: 'DRM/login-walled streaming platforms cannot be downloaded automatically; upload files directly (up to 200 MB audio/video, 100 MB documents).',
    },
    {
      area: 'Native Android Control & APK/AAB',
      requirement: 'System-wide overlay, AccessibilityService automation, Android Back, 16 KB page-size runtime test.',
      status: 'blocked_android_os',
      evidence: 'Web sandbox + valid Android intent:// deep-link generation + in-app Back/Home history stack implemented here.',
      remainingAction: 'Build and test on physical Android devices in separate Android/Kotlin repository.',
    },
  ];
  res.json({ rows });
});

// ---------------------------------------------------------------------------
// Chat Plan Approval & Permission Gate Execution Routes
// ---------------------------------------------------------------------------
app.post('/api/chat/execute-plan', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      threadId: z.string(),
      messageId: z.string(),
      decision: z.enum(['approve', 'cancel']),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid plan approval request.' });
    return;
  }
  const store = loadStore();
  const thread = store.threads[parsed.data.threadId];
  if (!thread || thread.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const msg = thread.messages.find((m) => m.id === parsed.data.messageId);
  if (!msg || !msg.executionPlan) {
    res.status(404).json({ error: 'Execution plan not found.' });
    return;
  }
  if (parsed.data.decision === 'cancel') {
    msg.executionPlan.status = 'cancelled';
    msg.executionPlan.resultNote = 'Cancelled before running.';
    persistStore();
    res.json({ thread });
    return;
  }

  const action = msg.executionPlan.action;
  let resultSummary = '';
  let ok = true;
  let linkedMissionId: string | undefined;
  const userSpeed = req.auth!.user.preferences.speedMode || 'fast';
  if (action.kind === 'plugin_action' && action.pluginId && action.action) {
    const out = await executePluginAction(req.auth!.ownerId, action.pluginId, action.action, action.params || {});
    ok = out.ok;
    resultSummary = out.ok
      ? `${out.summary}\n\n\`\`\`json\n${JSON.stringify(out.data, null, 2).slice(0, 4000)}\n\`\`\``
      : out.error || 'Plugin action failed.';
  } else if (action.originalMessage) {
    const lowerOrig = action.originalMessage.toLowerCase();
    const multiCount = [
      /(research|investigate|compare|market|sources)/i.test(lowerOrig),
      /(document|report|plan|roadmap|pdf|memo)/i.test(lowerOrig),
      /(spreadsheet|csv|table|budget|matrix)/i.test(lowerOrig),
      /(slide|presentation|deck|pptx)/i.test(lowerOrig),
      /(build|create|code|app|website|project|module)/i.test(lowerOrig),
      /(self[- ]build|upgrade rare|capability gap)/i.test(lowerOrig),
      /(alarm|wifi|wi-fi|bluetooth|do not disturb|dnd)/i.test(lowerOrig),
    ].filter(Boolean).length;
    if (/\b(orchestrate|multi[- ]agent|autonomous mission|run mission)\b/i.test(lowerOrig) || multiCount >= 2) {
      const mission = await createMission({
        ownerId: req.auth!.ownerId,
        objective: action.originalMessage,
        preferredModelId: req.auth!.user.preferences.defaultModelId,
        useAiPlanner: userSpeed !== 'fast',
        autoStart: true,
      });
      linkedMissionId = mission.id;
      resultSummary = `Launched **${mission.complexity.replace('_', ' ')} autonomous mission** (\`${mission.id}\`) with ${mission.teamStrategy.activeAgentIds.length} specialist agent(s) across ${mission.nodes.length} node(s).\n\n${mission.teamStrategy.summary}`;
    } else {
      const dispatched = await executeIntegratedRequest({
        ownerId: req.auth!.ownerId,
        text: action.originalMessage,
        modelId: req.auth!.user.preferences.defaultModelId,
        forceDispatch: false,
      });
      if (dispatched.handled) {
        resultSummary = dispatched.summaryText;
        msg.linkedArtifacts = dispatched.linkedArtifacts;
      } else {
        const reply = await runInteraction({
          modelId: req.auth!.user.preferences.defaultModelId,
          taskCategory: 'chat',
          preferFast: userSpeed === 'fast',
          input: [{ type: 'user_input', content: [{ type: 'text', text: action.originalMessage }] }],
          systemInstruction: 'Carry out the approved plan concisely and clearly.',
        });
        resultSummary = reply.interaction.output_text || 'Plan executed.';
      }
    }
  } else {
    resultSummary = 'Plan approved.';
  }

  msg.executionPlan.status = ok ? 'executed' : 'failed';
  msg.executionPlan.resultNote = ok ? 'Executed after approval.' : resultSummary.slice(0, 200);
  const followUp: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    text: ok ? resultSummary : `Plan execution failed: ${resultSummary}`,
    modelUsed: linkedMissionId ? 'rare-orchestrator' : action.pluginId ? `plugin:${action.pluginId}` : 'rare-executor',
    linkedArtifacts: msg.linkedArtifacts,
    linkedMissionId,
    createdAt: new Date().toISOString(),
  };
  thread.messages.push(followUp);
  thread.updatedAt = new Date().toISOString();
  persistStore();
  res.json({ thread });
});

app.post('/api/chat/approve-action', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      threadId: z.string(),
      messageId: z.string(),
      decision: z.enum(['allow', 'deny', 'allow_and_auto']),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid permission decision.' });
    return;
  }
  const store = loadStore();
  const thread = store.threads[parsed.data.threadId];
  if (!thread || thread.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const msg = thread.messages.find((m) => m.id === parsed.data.messageId);
  if (!msg || !msg.permissionRequest) {
    res.status(404).json({ error: 'Permission request not found.' });
    return;
  }
  if (parsed.data.decision === 'deny') {
    msg.permissionRequest.status = 'denied';
    msg.permissionRequest.resultNote = 'Denied by user.';
    persistStore();
    res.json({ thread });
    return;
  }
  if (parsed.data.decision === 'allow_and_auto') {
    const userRec = store.users[req.auth!.ownerId];
    if (userRec) {
      userRec.profile.preferences.permissionMode = 'auto';
    }
  }

  const action = msg.permissionRequest.action;
  let resultSummary = '';
  let ok = true;
  let linkedMissionId: string | undefined;
  const userSpeed = req.auth!.user.preferences.speedMode || 'fast';
  if (action.kind === 'plugin_action' && action.pluginId && action.action) {
    const out = await executePluginAction(req.auth!.ownerId, action.pluginId, action.action, action.params || {});
    ok = out.ok;
    resultSummary = out.ok
      ? `${out.summary}\n\n\`\`\`json\n${JSON.stringify(out.data, null, 2).slice(0, 4000)}\n\`\`\``
      : out.error || 'Plugin action failed.';
  } else if (action.originalMessage) {
    const lowerOrig = action.originalMessage.toLowerCase();
    const multiCount = [
      /(research|investigate|compare|market|sources)/i.test(lowerOrig),
      /(document|report|plan|roadmap|pdf|memo)/i.test(lowerOrig),
      /(spreadsheet|csv|table|budget|matrix)/i.test(lowerOrig),
      /(slide|presentation|deck|pptx)/i.test(lowerOrig),
      /(build|create|code|app|website|project|module)/i.test(lowerOrig),
      /(self[- ]build|upgrade rare|capability gap)/i.test(lowerOrig),
      /(alarm|wifi|wi-fi|bluetooth|do not disturb|dnd)/i.test(lowerOrig),
    ].filter(Boolean).length;
    if (/\b(orchestrate|multi[- ]agent|autonomous mission|run mission)\b/i.test(lowerOrig) || multiCount >= 2) {
      const mission = await createMission({
        ownerId: req.auth!.ownerId,
        objective: action.originalMessage,
        preferredModelId: req.auth!.user.preferences.defaultModelId,
        useAiPlanner: userSpeed !== 'fast',
        autoStart: true,
      });
      linkedMissionId = mission.id;
      resultSummary = `Approved and launched **${mission.complexity.replace('_', ' ')} autonomous mission** (\`${mission.id}\`) with ${mission.teamStrategy.activeAgentIds.length} specialist agent(s).\n\n${mission.teamStrategy.summary}`;
    } else {
      const dispatched = await executeIntegratedRequest({
        ownerId: req.auth!.ownerId,
        text: action.originalMessage,
        modelId: req.auth!.user.preferences.defaultModelId,
        forceDispatch: false,
      });
      if (dispatched.handled) {
        resultSummary = dispatched.summaryText;
        msg.linkedArtifacts = dispatched.linkedArtifacts;
      } else {
        const reply = await runInteraction({
          modelId: req.auth!.user.preferences.defaultModelId,
          taskCategory: 'chat',
          preferFast: userSpeed === 'fast',
          input: [{ type: 'user_input', content: [{ type: 'text', text: action.originalMessage }] }],
          systemInstruction: 'The user approved this request. Respond concisely and truthfully about platform capabilities.',
        });
        resultSummary = reply.interaction.output_text || 'Completed.';
      }
    }
  }

  msg.permissionRequest.status = ok ? 'executed' : 'failed';
  msg.permissionRequest.resultNote = ok ? 'Approved and completed.' : resultSummary.slice(0, 200);
  const followUp: ChatMessage = {
    id: crypto.randomUUID(),
    role: 'assistant',
    text: ok ? resultSummary : `Action failed: ${resultSummary}`,
    modelUsed: linkedMissionId ? 'rare-orchestrator' : action.pluginId ? `plugin:${action.pluginId}` : 'rare-executor',
    linkedArtifacts: msg.linkedArtifacts,
    linkedMissionId,
    createdAt: new Date().toISOString(),
  };
  thread.messages.push(followUp);
  thread.updatedAt = new Date().toISOString();
  persistStore();
  res.json({
    thread,
    user: parsed.data.decision === 'allow_and_auto' ? store.users[req.auth!.ownerId]?.profile : undefined,
  });
});

// ---------------------------------------------------------------------------
// Extensible Plugins Hub APIs (72+ built-in + unlimited custom plugins)
// ---------------------------------------------------------------------------
app.get('/api/plugins', (req, res) => {
  res.json({
    plugins: listPluginsForOwner(req.auth!.ownerId),
    persistentEncryptionConfigured: hasPersistentPluginKey(),
  });
});

app.post('/api/plugins/custom', (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(50),
      description: z.string().trim().max(240).default('Custom REST plugin'),
      baseUrl: z.string().trim().url(),
      authHeader: z.string().trim().min(2).max(40).default('Authorization'),
      healthPath: z.string().trim().max(120).optional(),
      token: z.string().trim().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid custom plugin definition.' });
    return;
  }
  const checked = validateExternalUrl(parsed.data.baseUrl);
  if (!checked.ok) {
    res.status(400).json({ error: checked.reason });
    return;
  }
  const store = loadStore();
  const ownerId = req.auth!.ownerId;
  if (!store.customPlugins) store.customPlugins = {};
  if (!store.customPlugins[ownerId]) store.customPlugins[ownerId] = [];
  const id = `custom-${crypto.randomUUID().slice(0, 8)}`;
  store.customPlugins[ownerId].push({
    id,
    name: parsed.data.name,
    category: 'Custom',
    description: parsed.data.description,
    baseUrl: checked.url.origin + checked.url.pathname.replace(/\/+$/, ''),
    authHeader: parsed.data.authHeader,
    healthPath: parsed.data.healthPath || undefined,
    createdAt: new Date().toISOString(),
  });
  persistStore();
  if (parsed.data.token) {
    setPluginConnection(ownerId, id, parsed.data.token, undefined, checked.url.hostname, undefined);
  }
  res.status(201).json({ id, plugins: listPluginsForOwner(ownerId) });
});

app.delete('/api/plugins/custom/:id', (req, res) => {
  const store = loadStore();
  const ownerId = req.auth!.ownerId;
  const list = store.customPlugins?.[ownerId] || [];
  store.customPlugins = store.customPlugins || {};
  store.customPlugins[ownerId] = list.filter((c) => c.id !== req.params.id);
  disconnectPlugin(ownerId, req.params.id);
  persistStore();
  res.json({ plugins: listPluginsForOwner(ownerId) });
});

app.post('/api/plugins/:id/connect', async (req, res) => {
  const parsed = z
    .object({
      token: z.string().trim().min(1).max(2000),
      extraFields: z.record(z.string(), z.string()).optional(),
      skipVerify: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid token, key, or webhook URL.' });
    return;
  }
  const ownerId = req.auth!.ownerId;
  const pluginId = req.params.id;
  const store = loadStore();
  const custom = (store.customPlugins?.[ownerId] || []).find((c) => c.id === pluginId);
  let accountLabel: string | undefined;
  let verifiedAt: string | undefined;

  if (!parsed.data.skipVerify) {
    const check = await verifyPluginCredential(
      pluginId,
      parsed.data.token,
      parsed.data.extraFields || {},
      custom?.baseUrl,
      custom?.authHeader,
      custom?.healthPath
    );
    if (!check.ok) {
      res.status(400).json({ error: check.error || 'Could not verify credential.' });
      return;
    }
    accountLabel = check.accountLabel;
    verifiedAt = new Date().toISOString();
  }

  setPluginConnection(ownerId, pluginId, parsed.data.token, parsed.data.extraFields, accountLabel, verifiedAt);
  appendAudit({
    ownerId,
    action: `plugin.${pluginId}.connect`,
    actor: ownerId,
    provider: pluginId,
    outcome: 'succeeded',
    detail: `Connected ${pluginId}${accountLabel ? ` (${accountLabel})` : ''}.`,
  });
  res.json({ plugins: listPluginsForOwner(ownerId), accountLabel });
});

app.delete('/api/plugins/:id/disconnect', (req, res) => {
  disconnectPlugin(req.auth!.ownerId, req.params.id);
  res.json({ plugins: listPluginsForOwner(req.auth!.ownerId) });
});

app.post('/api/plugins/:id/action', async (req, res) => {
  const parsed = z
    .object({
      action: z.string().min(1).max(60),
      params: z.record(z.string(), z.unknown()).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid plugin action payload.' });
    return;
  }
  const result = await executePluginAction(req.auth!.ownerId, req.params.id, parsed.data.action, parsed.data.params || {});
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Plugin action failed.' });
    return;
  }
  appendAudit({
    ownerId: req.auth!.ownerId,
    action: `plugin.${req.params.id}.${parsed.data.action}`,
    actor: req.auth!.ownerId,
    provider: req.params.id,
    outcome: 'succeeded',
    detail: result.summary,
  });
  res.json(result);
});

// ---------------------------------------------------------------------------
// RARE Autonomous Operating System: Agents, Memory, Missions & Verification
// ---------------------------------------------------------------------------
app.get('/api/agents', (req, res) => {
  res.json({ agents: listAllAgents(req.auth!.ownerId) });
});

app.get('/api/memory', (req, res) => {
  const cat = typeof req.query.category === 'string' ? req.query.category : undefined;
  const allowed = new Set([
    'user_memory',
    'project_memory',
    'task_memory',
    'agent_working_memory',
    'technical_knowledge',
    'execution_history',
  ]);
  const memories = listMemoriesForOwner(
    req.auth!.ownerId,
    cat && allowed.has(cat) ? (cat as Parameters<typeof listMemoriesForOwner>[1]) : undefined
  );
  res.json({ memories });
});

app.post('/api/memory', (req, res) => {
  const parsed = z
    .object({
      category: z.enum([
        'user_memory',
        'project_memory',
        'task_memory',
        'agent_working_memory',
        'technical_knowledge',
        'execution_history',
      ]),
      key: z.string().min(1).max(80),
      title: z.string().min(1).max(140),
      content: z.string().min(1).max(8000),
      tags: z.array(z.string().max(32)).max(12).optional(),
      confidence: z.number().min(0.05).max(1).optional(),
      uncertainty: z.string().max(300).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid memory payload.' });
    return;
  }
  const result = upsertMemory({
    ownerId: req.auth!.ownerId,
    category: parsed.data.category,
    key: parsed.data.key,
    title: parsed.data.title,
    content: parsed.data.content,
    tags: parsed.data.tags,
    source: 'user_explicit',
    confidence: parsed.data.confidence ?? 0.95,
    uncertainty: parsed.data.uncertainty,
  });
  res.status(201).json({ memory: result.entry, deduplicated: result.deduplicated });
});

app.delete('/api/memory/:id', (req, res) => {
  const ok = deleteMemoryForOwner(req.auth!.ownerId, req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Memory entry not found.' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/missions', (req, res) => {
  const store = loadStore();
  const missions = Object.values(store.missions || {})
    .filter((m) => m.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ missions });
});

app.get('/api/missions/:id', (req, res) => {
  const store = loadStore();
  const mission = store.missions?.[req.params.id];
  if (!mission || mission.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Mission not found.' });
    return;
  }
  res.json({ mission });
});

app.post('/api/missions', aiLimiter, async (req, res) => {
  const parsed = z
    .object({
      objective: z.string().min(3).max(2000),
      useAiPlanner: z.boolean().optional(),
      runSync: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a clear mission objective (minimum 3 characters).' });
    return;
  }
  try {
    const mission = await createMission({
      ownerId: req.auth!.ownerId,
      objective: parsed.data.objective,
      preferredModelId: req.auth!.user.preferences.defaultModelId,
      useAiPlanner: parsed.data.useAiPlanner ?? true,
      autoStart: !parsed.data.runSync,
    });
    if (parsed.data.runSync && !mission.approvalRequired) {
      const done = await runMissionToCompletion(mission.id);
      res.status(201).json({ mission: done });
      return;
    }
    res.status(201).json({ mission });
  } catch (err) {
    const classified = classifyUpstreamError(err);
    res.status(classified.status).json({ error: classified.message });
  }
});

app.post('/api/missions/:id/pause', (req, res) => {
  try {
    const mission = pauseMission(req.auth!.ownerId, req.params.id);
    res.json({ mission });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Mission not found.' });
  }
});

app.post('/api/missions/:id/resume', (req, res) => {
  try {
    const mission = resumeMission(req.auth!.ownerId, req.params.id);
    res.json({ mission });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Mission not found.' });
  }
});

app.post('/api/missions/:id/cancel', (req, res) => {
  try {
    const mission = cancelMission(req.auth!.ownerId, req.params.id);
    res.json({ mission });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Mission not found.' });
  }
});

app.post('/api/missions/:id/redirect', (req, res) => {
  const parsed = z.object({ instruction: z.string().min(3).max(800) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a clear redirection instruction.' });
    return;
  }
  try {
    const mission = redirectMission(req.auth!.ownerId, req.params.id, parsed.data.instruction);
    res.json({ mission });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Mission not found.' });
  }
});

app.post('/api/missions/:id/approve', (req, res) => {
  const parsed = z.object({ decision: z.enum(['approved', 'rejected']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Decision must be approved or rejected.' });
    return;
  }
  try {
    const mission = resolveMissionApproval(req.auth!.ownerId, req.params.id, parsed.data.decision);
    res.json({ mission });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Mission not found.' });
  }
});

app.delete('/api/missions/:id', (req, res) => {
  const store = loadStore();
  const mission = store.missions?.[req.params.id];
  if (!mission || mission.ownerId !== req.auth!.ownerId) {
    res.status(404).json({ error: 'Mission not found.' });
    return;
  }
  delete store.missions[req.params.id];
  persistStore();
  res.json({ ok: true });
});

app.get('/api/tests/runs', (req, res) => {
  const store = loadStore();
  const runs = Object.values(store.testSuiteRuns || {})
    .filter((r) => r.ownerId === req.auth!.ownerId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 10);
  res.json({ runs });
});

app.post('/api/tests/run', aiLimiter, async (req, res) => {
  const useLiveAi = Boolean(req.body?.useLiveAi);
  try {
    const run = await runAutonomousOsVerificationSuite(req.auth!.ownerId, { useLiveAi });
    appendAudit({
      ownerId: req.auth!.ownerId,
      action: 'os.verification_suite',
      actor: req.auth!.ownerId,
      outcome: run.totalFailed === 0 ? 'succeeded' : 'failed',
      detail: `Executed Tests A-L verification suite: ${run.totalPassed} passed, ${run.totalDegraded} degraded, ${run.totalFailed} failed.`,
      evidence: run.id,
    });
    res.status(201).json({ run });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Verification suite failed.' });
  }
});

app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
  const status = err.message.includes('File too large') ? 413 : 400;
  recordRuntimeError(`http:${req.method} ${req.path}`, `[HTTP ${status}] ${err.message || 'Invalid request.'}`);
  res.status(status).json({ error: err.message || 'Invalid request.' });
});

// ---------------------------------------------------------------------------
// Live Voice Call WebSocket Bridge (gemini-4-live, v1beta)
// ---------------------------------------------------------------------------
function resolveWsIdentity(req: http.IncomingMessage): {
  ownerId?: string;
  assistantName: string;
  preferredUserName: string;
  voiceName: string;
} {
  let voiceFromQuery = '';
  try {
    const parsedUrl = new URL(req.url || '/api/live/voice', 'http://localhost');
    const qv = parsedUrl.searchParams.get('voice') || '';
    if (ALLOWED_VOICES.has(qv)) voiceFromQuery = qv;
  } catch {
    // ignore malformed query
  }
  try {
    const store = loadStore();
    const rawCookie = req.headers.cookie || '';
    const match = rawCookie.match(/(?:^|;\s*)rare_session=([^;]+)/);
    const token = match ? decodeURIComponent(match[1]) : '';
    const tokenHash = token ? sha256Hex(token) : '';
    const sess = tokenHash ? store.sessions[tokenHash] : undefined;
    const ownerId =
      sess && new Date(sess.expiresAt).getTime() > Date.now() ? sess.userId : undefined;
    if (ownerId && store.users[ownerId]) {
      const prefs = store.users[ownerId].profile.preferences;
      const savedVoice = prefs.voiceName && ALLOWED_VOICES.has(prefs.voiceName) ? prefs.voiceName : 'Zephyr';
      return {
        ownerId,
        assistantName: prefs.assistantName || 'Rare',
        preferredUserName: prefs.preferredUserName || '',
        voiceName: voiceFromQuery || savedVoice,
      };
    }
    const guestMatch = rawCookie.match(/(?:^|;\s*)rare_guest=([^;]+)/);
    const guestId = guestMatch ? decodeURIComponent(guestMatch[1]) : '';
    if (guestId && /^guest-[a-z0-9]{12,48}$/.test(guestId) && store.users[guestId]) {
      const prefs = store.users[guestId].profile.preferences;
      const savedVoice = prefs.voiceName && ALLOWED_VOICES.has(prefs.voiceName) ? prefs.voiceName : 'Zephyr';
      return {
        ownerId: guestId,
        assistantName: prefs.assistantName || 'Rare',
        preferredUserName: prefs.preferredUserName || '',
        voiceName: voiceFromQuery || savedVoice,
      };
    }
  } catch {
    // default fallback
  }
  return { assistantName: 'Rare', preferredUserName: '', voiceName: voiceFromQuery || 'Zephyr' };
}

// ---------------------------------------------------------------------------
// Vite Middleware (Dev) or Static Assets (Prod)
// ---------------------------------------------------------------------------
const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/api/live/voice' });

  wss.on('connection', async (clientWs, req) => {
    const identity = resolveWsIdentity(req);
    let session: Awaited<ReturnType<ReturnType<typeof getLiveAiClient>['live']['connect']>> | null = null;
    let closed = false;

    const safeSend = (payload: Record<string, unknown>) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      const liveAi = getLiveAiClient();
      const speechContext = identity.ownerId ? buildSpeechPromptContext(identity.ownerId) : '';
      const systemPrompt = [
        `You are ${identity.assistantName}, a friendly, warm, natural personal AI assistant on a live two-way voice call.`,
        identity.preferredUserName
          ? `Call the user "${identity.preferredUserName}".`
          : 'Speak naturally, warmly, and concisely like a real phone call.',
        speechContext ? `Adapt your listening and transcription to this speaker's profile:\n${speechContext}` : '',
        'Keep replies brief and conversational (1-3 sentences unless asked for detail). Never claim to control physical phone hardware outside the web workspace.',
      ].filter(Boolean).join(' ');

      safeSend({ type: 'status', status: 'connecting', assistantName: identity.assistantName, voiceName: identity.voiceName });

      const liveCandidates = getOrderedSpecialistModels('live_voice');
      let lastLiveErr: unknown;
      for (const liveModel of liveCandidates) {
        try {
          session = await liveAi.live.connect({
            model: liveModel,
            config: {
              responseModalities: [Modality.AUDIO],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: identity.voiceName } },
              },
              systemInstruction: {
                parts: [{ text: systemPrompt }],
              },
            },
            callbacks: {
              onopen: () => {
                safeSend({ type: 'status', status: 'connected', assistantName: identity.assistantName, modelUsed: liveModel });
              },
              onmessage: (message: LiveServerMessage) => {
                if (closed) return;
                const sc = message.serverContent;
                if (!sc) return;
                if (sc.interrupted) {
                  safeSend({ type: 'interrupted' });
                }
                if (sc.inputTranscription?.text) {
                  const rawInput = sc.inputTranscription.text;
                  const adapted = identity.ownerId
                    ? applyLearnedSpeechCorrections(identity.ownerId, rawInput, { trackTranscription: false })
                    : { text: rawInput, rawText: rawInput, applied: [] };
                  safeSend({
                    type: 'input_transcript',
                    text: adapted.text,
                    rawText: adapted.rawText,
                    appliedCorrections: adapted.applied,
                  });
                }
                if (sc.outputTranscription?.text) {
                  safeSend({ type: 'output_transcript', text: sc.outputTranscription.text });
                }
                const parts = sc.modelTurn?.parts;
                if (Array.isArray(parts)) {
                  for (const part of parts) {
                    if (part.inlineData?.data) {
                      safeSend({ type: 'audio', data: part.inlineData.data, mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000' });
                    }
                  }
                }
                if (sc.turnComplete) {
                  safeSend({ type: 'turn_complete' });
                }
              },
              onerror: (err: unknown) => {
                const msg = err instanceof Error ? err.message : 'Live voice session error.';
                safeSend({ type: 'error', message: msg });
              },
              onclose: () => {
                if (!closed) {
                  safeSend({ type: 'status', status: 'disconnected' });
                }
              },
            },
          });
          lastLiveErr = undefined;
          break;
        } catch (connErr) {
          lastLiveErr = connErr;
        }
      }
      if (!session) {
        throw lastLiveErr instanceof Error ? lastLiveErr : new Error('Could not connect any live voice model.');
      }
    } catch (err) {
      const classified = classifyUpstreamError(err);
      safeSend({ type: 'error', message: classified.message });
      try {
        clientWs.close();
      } catch {
        // ignore
      }
      return;
    }

    clientWs.on('message', (raw) => {
      if (closed || !session) return;
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; data?: string; mimeType?: string; text?: string };
        if (msg.type === 'audio' && msg.data) {
          session.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: msg.mimeType || 'audio/pcm;rate=16000',
            },
          });
        } else if (msg.type === 'text' && msg.text) {
          session.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: msg.text }] }],
            turnComplete: true,
          });
        }
      } catch {
        // ignore malformed client frame
      }
    });

    clientWs.on('close', () => {
      closed = true;
      try {
        session?.close();
      } catch {
        // ignore
      }
      session = null;
    });
  });

  const recoveredMissions = recoverInterruptedMissionsOnBoot();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Rare server listening on http://localhost:${PORT}${recoveredMissions ? ` (resumed ${recoveredMissions} checkpointed mission(s))` : ''}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Rare server:', err);
  process.exit(1);
});
