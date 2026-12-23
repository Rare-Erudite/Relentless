import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentDefinition,
  AuditEntry,
  ChatThread,
  DeviceSandboxState,
  DocumentItem,
  DurableTask,
  IntegrationEntry,
  MemoryEntry,
  MissionRun,
  ResearchReport,
  SelfBuildProposal,
  SoftwareProject,
  SpeechProfile,
  StudioArtifact,
  TestSuiteRun,
  UserProfile,
  VoiceCloneProfile,
} from '../src/types.ts';
import { redactSecrets, safeResolveInside } from './security.ts';

export interface StoredUserRecord {
  profile: UserProfile;
  passwordHash: string;
  passwordSalt: string;
}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  isGuest: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface RareStoreData {
  version: number;
  users: Record<string, StoredUserRecord>;
  usersByEmail: Record<string, string>;
  sessions: Record<string, SessionRecord>;
  tasks: Record<string, DurableTask>;
  missions: Record<string, MissionRun>;
  memories: Record<string, MemoryEntry>;
  customAgents: Record<string, AgentDefinition[]>;
  testSuiteRuns: Record<string, TestSuiteRun>;
  threads: Record<string, ChatThread>;
  documents: Record<string, DocumentItem>;
  researchReports: Record<string, ResearchReport>;
  projects: Record<string, SoftwareProject>;
  proposals: Record<string, SelfBuildProposal>;
  studioArtifacts: Record<string, StudioArtifact>;
  voiceProfiles: Record<string, VoiceCloneProfile>;
  speechProfiles?: Record<string, SpeechProfile>;
  sharedChats?: Record<string, {
    id: string;
    ownerId: string;
    threadId: string;
    title: string;
    messages: Array<{ role: 'user' | 'assistant'; text: string; createdAt: string; modelUsed?: string }>;
    createdAt: string;
  }>;
  deviceStates: Record<string, DeviceSandboxState>;
  userIntegrations: Record<string, string[]>;
  customPlugins?: Record<string, Array<{
    id: string;
    name: string;
    category: string;
    description: string;
    baseUrl: string;
    authHeader: string;
    healthPath?: string;
    createdAt: string;
  }>>;
  pluginMetadata?: Record<string, Record<string, {
    connected: boolean;
    accountLabel?: string;
    last4?: string;
    verifiedAt?: string;
    extraFields?: Record<string, string>;
    encryptedToken?: string;
  }>>;
  auditLog: AuditEntry[];
  migratedDefaultModelAuto?: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_FILE = path.resolve(DATA_DIR, 'rare-store.json');
export const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');

function createDefaultData(): RareStoreData {
  return {
    version: 3,
    users: {},
    usersByEmail: {},
    sessions: {},
    tasks: {},
    missions: {},
    memories: {},
    customAgents: {},
    testSuiteRuns: {},
    threads: {},
    documents: {},
    researchReports: {},
    projects: {},
    proposals: {},
    studioArtifacts: {},
    voiceProfiles: {},
    speechProfiles: {},
    sharedChats: {},
    deviceStates: {},
    userIntegrations: {},
    customPlugins: {},
    pluginMetadata: {},
    auditLog: [],
  };
}

export function createDefaultDeviceState(): DeviceSandboxState {
  return {
    activeScreen: 'home',
    wifiEnabled: true,
    bluetoothEnabled: false,
    mobileDataEnabled: true,
    airplaneMode: false,
    locationEnabled: true,
    hotspotEnabled: false,
    flashlightEnabled: false,
    batterySaver: false,
    autoRotate: true,
    nfcEnabled: false,
    ringerMode: 'ring',
    volume: 70,
    doNotDisturb: false,
    brightness: 72,
    alarms: [
      { id: 'alarm-default-1', time: '07:00', label: 'Weekday morning', enabled: true },
    ],
    notes: [
      {
        id: 'note-default-1',
        title: 'Rare Sandbox Checklist',
        body: 'Verify closed-loop observe -> act -> verify before reporting task success.',
        updatedAt: new Date().toISOString(),
      },
    ],
    lastUpdated: new Date().toISOString(),
  };
}

export const PLATFORM_INTEGRATION_CATALOGUE: Omit<IntegrationEntry, 'userConnected'>[] = [
  {
    id: 'google-workspace',
    name: 'Google Workspace',
    category: 'Workspace',
    description: 'Drive, Docs, Calendar, and Gmail access via least-privilege official OAuth.',
    currentStage: 'listed',
    stages: {
      listed: true,
      code_adapter: false,
      provider_registered: false,
      credential_captured: false,
      authenticated: false,
      e2e_verified: false,
    },
    ownerActionRequired: 'Configure Google Cloud OAuth client and approve requested scopes.',
    officialFlow: 'OAuth 2.0 (PKCE / Authorization Code)',
    billingNotice: 'Free tier available for personal accounts; no billing enabled.',
  },
  {
    id: 'ticktick',
    name: 'TickTick',
    category: 'Productivity',
    description: 'Task lists, reminders, and schedule sync via official Open API.',
    currentStage: 'listed',
    stages: {
      listed: true,
      code_adapter: false,
      provider_registered: false,
      credential_captured: false,
      authenticated: false,
      e2e_verified: false,
    },
    ownerActionRequired: 'Audit existing TickTick registration before creating any new app credentials.',
    officialFlow: 'OAuth 2.0 Open API',
    billingNotice: 'Personal Open API access; avoid duplicate task-manager adapters.',
  },
  {
    id: 'todoist',
    name: 'Todoist',
    category: 'Productivity',
    description: 'Alternative task manager connector — review against TickTick to avoid duplicates.',
    currentStage: 'listed',
    stages: {
      listed: true,
      code_adapter: false,
      provider_registered: false,
      credential_captured: false,
      authenticated: false,
      e2e_verified: false,
    },
    ownerActionRequired: 'Decide whether Todoist is needed alongside TickTick before registering.',
    officialFlow: 'OAuth 2.0 REST API v2',
    billingNotice: 'Free developer account; no paid upgrades.',
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'Knowledge',
    description: 'Search, read, and create pages and structured databases in authorised workspaces.',
    currentStage: 'listed',
    stages: {
      listed: true,
      code_adapter: false,
      provider_registered: false,
      credential_captured: false,
      authenticated: false,
      e2e_verified: false,
    },
    ownerActionRequired: 'Create or reuse an internal Notion integration token with minimal page access.',
    officialFlow: 'OAuth 2.0 Public Integration',
    billingNotice: 'No billing required for standard API access.',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'Messaging',
    description: 'Read authorised channels, post approved updates, and respond to mentions.',
    currentStage: 'listed',
    stages: {
      listed: true,
      code_adapter: false,
      provider_registered: false,
      credential_captured: false,
      authenticated: false,
      e2e_verified: false,
    },
    ownerActionRequired: 'Register or reuse Slack App manifest with least-privilege bot/user scopes.',
    officialFlow: 'OAuth 2.0 v2',
    billingNotice: 'Free Slack workspace tier compatible.',
  },
  {
    id: 'telegram',
    name: 'Telegram',
    category: 'Messaging',
    description: 'Send and receive task alerts or assistant messages through an authorised bot.',
    currentStage: 'listed',
    stages: {
      listed: true,
      code_adapter: false,
      provider_registered: false,
      credential_captured: false,
      authenticated: false,
      e2e_verified: false,
    },
    ownerActionRequired: 'Create bot via BotFather and store the token securely in server secrets.',
    officialFlow: 'Bot API HTTPS Webhook / Long Polling',
    billingNotice: 'Free Bot API.',
  },
  {
    id: 'discord',
    name: 'Discord',
    category: 'Messaging',
    description: 'Interact with authorised server channels and receive task completion updates.',
    currentStage: 'listed',
    stages: {
      listed: true,
      code_adapter: false,
      provider_registered: false,
      credential_captured: false,
      authenticated: false,
      e2e_verified: false,
    },
    ownerActionRequired: 'Register Discord Application and grant only required channel permissions.',
    officialFlow: 'OAuth 2.0 + Bot Gateway',
    billingNotice: 'Free Developer Portal tier.',
  },
];

let cache: RareStoreData | null = null;

function ensureDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

export function loadStore(): RareStoreData {
  if (cache) return cache;
  ensureDirs();
  if (!fs.existsSync(STORE_FILE)) {
    cache = createDefaultData();
    persistStore();
    return cache;
  }
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<RareStoreData>;
    cache = { ...createDefaultData(), ...parsed };
  } catch {
    cache = createDefaultData();
  }
  if (!cache.migratedDefaultModelAuto) {
    let changed = false;
    for (const rec of Object.values(cache.users || {})) {
      if (rec?.profile?.preferences?.defaultModelId === 'gemini-helium') {
        rec.profile.preferences.defaultModelId = 'auto';
        changed = true;
      }
    }
    cache.migratedDefaultModelAuto = true;
    if (changed || fs.existsSync(STORE_FILE)) persistStore();
  }
  return cache;
}

export function persistStore(): void {
  ensureDirs();
  const data = cache ?? createDefaultData();
  const tmpFile = `${STORE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, STORE_FILE);
}

export function appendAudit(entry: Omit<AuditEntry, 'id' | 'timestamp'>): AuditEntry {
  const store = loadStore();
  const record: AuditEntry = {
    id: crypto.randomUUID(),
    ownerId: entry.ownerId,
    action: entry.action,
    actor: entry.actor,
    provider: entry.provider,
    outcome: entry.outcome,
    detail: redactSecrets(entry.detail),
    evidence: entry.evidence ? redactSecrets(entry.evidence) : undefined,
    timestamp: new Date().toISOString(),
  };
  store.auditLog.unshift(record);
  if (store.auditLog.length > 500) {
    store.auditLog.length = 500;
  }
  persistStore();
  return record;
}

export function getDeviceStateForUser(ownerId: string): DeviceSandboxState {
  const store = loadStore();
  if (!store.deviceStates[ownerId]) {
    store.deviceStates[ownerId] = createDefaultDeviceState();
    persistStore();
  }
  return store.deviceStates[ownerId];
}

export function saveBinaryDocument(docId: string, ext: string, buffer: Buffer): string | null {
  ensureDirs();
  const target = safeResolveInside(UPLOAD_DIR, `${docId}${ext}`);
  if (!target) return null;
  fs.writeFileSync(target, buffer);
  return target;
}

export function readBinaryDocument(docId: string, ext: string): Buffer | null {
  const target = safeResolveInside(UPLOAD_DIR, `${docId}${ext}`);
  if (!target || !fs.existsSync(target)) return null;
  return fs.readFileSync(target);
}
