export type WorkspaceId =
  | 'chat'
  | 'tasks'
  | 'documents'
  | 'studio'
  | 'research'
  | 'projects'
  | 'plugins'
  | 'self-build'
  | 'registry'
  | 'settings';

export type ExecutionMode = 'plan' | 'work';
export type PermissionMode = 'ask' | 'auto';
export type SpeedMode = 'fast' | 'balanced' | 'deep';

export type TaskCategory =
  | 'coding'
  | 'research'
  | 'transcribe'
  | 'documents'
  | 'studio'
  | 'slides'
  | 'tts'
  | 'live_voice'
  | 'chat';

export type AccentColor = 'blue' | 'purple' | 'red' | 'yellow' | 'green';

export type UpdateChannel = 'web-stable' | 'web-beta';

export type TaskStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'waiting_for_user'
  | 'paused'
  | 'recovering'
  | 'succeeded'
  | 'partially_completed'
  | 'failed'
  | 'cancelled';

export type StepStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'skipped'
  | 'failed'
  | 'waiting_for_user';

export type ClosedLoopPhase = 'observe' | 'interpret' | 'plan' | 'act' | 'verify';

export interface UserProfile {
  id: string;
  email: string | null;
  displayName: string;
  initials: string;
  isGuest: boolean;
  createdAt: string;
  preferences: {
    assistantName: string;
    preferredUserName: string;
    defaultModelId: string;
    tapFeedbackEnabled: boolean;
    tapMarkerColor: '#1D4ED8' | '#0F766E' | '#B45309' | '#DC2626';
    tapMarkerSize: 'sm' | 'md' | 'lg';
    wakePhraseEnabled: boolean;
    theme: 'light' | 'dark';
    accentColor: AccentColor;
    updateChannel: UpdateChannel;
    voiceName?: 'Zephyr' | 'Aoede' | 'Puck' | 'Kore' | 'Charon' | 'Fenrir';
    executionMode?: ExecutionMode;
    permissionMode?: PermissionMode;
    speedMode?: SpeedMode;
    allowPaidFallback: false; // Locked false per standing constraint unless changed by policy
  };
}

export interface VoiceCloneProfile {
  id: string;
  ownerId: string;
  name: string;
  provider: 'elevenlabs' | 'custom_local' | 'sample_saved';
  externalVoiceId?: string;
  sampleFilename: string;
  mimeType: string;
  sizeBytes: number;
  status: 'ready' | 'awaiting_api_key' | 'error';
  note: string;
  createdAt: string;
}

export type SpeechLearningContext = 'chat' | 'documents' | 'overlay' | 'live_voice' | 'manual';

export interface SpeechCorrection {
  id: string;
  fromPhrase: string;
  toPhrase: string;
  context: SpeechLearningContext;
  count: number;
  createdAt: string;
  lastAppliedAt?: string;
}

export interface SpeechProfile {
  ownerId: string;
  accentOrStyle: string;
  styleNotes: string;
  customVocabulary: string[];
  corrections: SpeechCorrection[];
  stats: {
    totalTranscriptions: number;
    totalCorrections: number;
    autoReplacementsApplied: number;
  };
  updatedAt: string;
}

export interface HomeContextResponse {
  greeting: string;
  subline: string;
  weatherNote?: string;
  suggestions: string[];
  personalized: boolean;
  generatedAt: string;
}

export interface TapEvent {
  id: string;
  x: number;
  y: number;
  label: string;
  action: 'tap' | 'input' | 'toggle' | 'scroll' | 'verify';
  targetScreen: string;
  timestamp: string;
}

export interface TaskObservation {
  id: string;
  phase: ClosedLoopPhase;
  summary: string;
  screenState?: string;
  verified?: boolean;
  timestamp: string;
}

export interface TaskStep {
  id: string;
  index: number;
  title: string;
  actionType: 'api' | 'intent' | 'ui_sandbox' | 'document' | 'research' | 'build' | 'verify' | 'user_action';
  target: string;
  idempotencyKey: string;
  nonIdempotent?: boolean;
  status: StepStatus;
  attempts: number;
  maxAttempts: number;
  payload?: Record<string, string | number | boolean>;
  result?: string;
  verification?: string;
  startedAt?: string;
  completedAt?: string;
  error?: string;
}

export interface DurableTask {
  id: string;
  ownerId: string;
  objective: string;
  workspace: WorkspaceId;
  status: TaskStatus;
  currentStepIndex: number;
  steps: TaskStep[];
  observations: TaskObservation[];
  tapEvents: TapEvent[];
  modelUsed: string;
  routeReason: string;
  deviceState?: DeviceSandboxState;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  scheduledFor?: string;
  scheduledChannel?: string;
  scheduledRecipient?: string;
  offlineCapable?: boolean;
  linkedDocumentId?: string;
  linkedProjectId?: string;
  linkedStudioId?: string;
}

export interface DeviceAlarm {
  id: string;
  time: string;
  label: string;
  enabled: boolean;
}

export interface DeviceNote {
  id: string;
  title: string;
  body: string;
  updatedAt: string;
}

export interface DeviceSandboxState {
  activeScreen: 'home' | 'clock' | 'settings' | 'notes';
  wifiEnabled: boolean;
  bluetoothEnabled?: boolean;
  mobileDataEnabled?: boolean;
  airplaneMode?: boolean;
  locationEnabled?: boolean;
  hotspotEnabled?: boolean;
  flashlightEnabled?: boolean;
  batterySaver?: boolean;
  autoRotate?: boolean;
  nfcEnabled?: boolean;
  ringerMode?: 'ring' | 'vibrate' | 'silent';
  volume?: number;
  doNotDisturb: boolean;
  brightness: number;
  alarms: DeviceAlarm[];
  notes: DeviceNote[];
  lastIntentUrl?: string;
  lastUpdated: string;
}

export interface LinkedArtifactCard {
  workspace: WorkspaceId;
  id: string;
  kind: 'document' | 'project' | 'research' | 'studio' | 'task' | 'scheduled_task';
  title: string;
  subtitle: string;
  downloadUrl?: string;
  downloadLabel?: string;
  secondaryDownloadUrl?: string;
  secondaryDownloadLabel?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  modelUsed?: string;
  taskCategory?: TaskCategory;
  routeReason?: string;
  switchedFrom?: string;
  createdAt: string;
  linkedTaskId?: string;
  linkedMissionId?: string;
  linkedDocumentId?: string;
  linkedArtifacts?: LinkedArtifactCard[];
  citations?: CitationSource[];
  executionPlan?: ChatExecutionPlan;
  permissionRequest?: ChatPermissionRequest;
  interrupted?: boolean;
  offline?: boolean;
  error?: string;
}

export interface ChatPlannedAction {
  kind: 'plugin_action' | 'durable_task' | 'chat_execute';
  pluginId?: string;
  action?: string;
  params?: Record<string, unknown>;
  originalMessage?: string;
  sensitive?: boolean;
  summary: string;
}

export interface ChatExecutionPlan {
  id: string;
  title: string;
  summary: string;
  steps: string[];
  riskLevel: 'low' | 'medium' | 'high';
  requiresApproval: boolean;
  status: 'pending' | 'approved' | 'executed' | 'cancelled' | 'failed';
  resultNote?: string;
  action: ChatPlannedAction;
}

export interface ChatPermissionRequest {
  id: string;
  title: string;
  detail: string;
  riskLevel: 'low' | 'medium' | 'high';
  sensitive: boolean;
  status: 'pending' | 'allowed' | 'denied' | 'executed' | 'failed';
  resultNote?: string;
  action: ChatPlannedAction;
}

export type PluginCategory =
  | 'Code & Git'
  | 'Hosting & Cloud'
  | 'Databases & Auth'
  | 'Productivity'
  | 'Messaging'
  | 'Design & Media'
  | 'Analytics & Monitoring'
  | 'Payments & Commerce'
  | 'Automation & AI'
  | 'Storage'
  | 'CRM & Support'
  | 'Custom';

export interface PluginCatalogItem {
  id: string;
  name: string;
  category: PluginCategory;
  description: string;
  website?: string;
  authLabel: string;
  authType: 'token' | 'webhook' | 'url_and_key' | 'oauth_ready' | 'custom';
  supportsLiveVerify: boolean;
  supportsActions: boolean;
  actions?: Array<{
    id: string;
    label: string;
    description: string;
    sensitive?: boolean;
    fields?: Array<{ name: string; label: string; placeholder: string; required?: boolean; type?: 'text' | 'textarea' }>;
  }>;
  extraFields?: Array<{ name: string; label: string; placeholder: string; required?: boolean }>;
  connected: boolean;
  accountLabel?: string;
  last4?: string;
  verifiedAt?: string;
  isCustom?: boolean;
  baseUrl?: string;
  authHeader?: string;
  healthPath?: string;
}

export interface ChatThread {
  id: string;
  ownerId: string;
  title: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface CitationSource {
  title: string;
  url: string;
  domain?: string;
}

export interface DocumentItem {
  id: string;
  ownerId: string;
  title: string;
  sourceType: 'upload' | 'url' | 'created' | 'research' | 'pdf_export' | 'transcript';
  originalFilename?: string;
  sourceUrl?: string;
  mimeType: string;
  sizeBytes: number;
  contentText: string;
  summary?: string;
  extractedPoints?: string[];
  sha256: string;
  hasBinary?: boolean;
  pdfExportReady?: boolean;
  transcribedByModel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchReport {
  id: string;
  ownerId: string;
  query: string;
  title: string;
  reportMarkdown: string;
  confirmedFacts: string[];
  uncertainties: string[];
  sources: CitationSource[];
  modelUsed: string;
  routeReason: string;
  documentId?: string;
  createdAt: string;
}

export interface ProjectFile {
  path: string;
  language: string;
  content: string;
}

export interface ProjectValidationCheck {
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
}

export interface SoftwareProject {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  stack: string;
  platforms?: string[];
  languages?: string[];
  files: ProjectFile[];
  validationChecks: ProjectValidationCheck[];
  modelUsed: string;
  publishedSlug?: string;
  publishedUrl?: string;
  publishedAt?: string;
  publishTarget?: 'rare-host' | 'github' | 'vercel';
  publishVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SelfBuildProposal {
  id: string;
  ownerId: string;
  title: string;
  gapIdentified: string;
  branchName: string;
  proposedDesign: string;
  filesTouched: string[];
  riskLevel: 'low' | 'medium' | 'high';
  diffPreview: string;
  status: 'draft' | 'reviewed' | 'approved' | 'rolled_back' | 'rejected';
  reviewNote?: string;
  createdAt: string;
  updatedAt: string;
}

export type ModelCostTier = 'free' | 'paid' | 'local';
export type ProviderHealth =
  | 'healthy'
  | 'degraded'
  | 'limit_reached'
  | 'unavailable'
  | 'unconfigured'
  | 'blocked_by_policy';

export interface ModelCapabilityEntry {
  id: string;
  provider: string;
  label: string;
  costTier: ModelCostTier;
  enabledByPolicy: boolean;
  policyNote: string;
  configured: boolean;
  envKeyHint?: string;
  endpointType: 'official_sdk' | 'openai_compatible' | 'optional_adapter';
  modality: 'chat' | 'audio_transcribe' | 'tts' | 'live_voice';
  failoverOrder?: number;
  capabilities: {
    text: boolean;
    vision: boolean;
    audio: boolean;
    tools: boolean;
    streaming: boolean;
    grounding: boolean;
  };
  contextWindow: string;
  health: ProviderHealth;
  limitExhaustedUntil?: string;
  cooldownReason?: string;
  bestFor?: TaskCategory[];
  lastCheckedAt?: string;
  lastLatencyMs?: number;
  circuitBreakerState: 'closed' | 'open' | 'half_open';
  consecutiveFailures: number;
  note: string;
}

export interface TaskRoutingEntry {
  category: TaskCategory;
  label: string;
  primaryModelId: string;
  fallbackChain: string[];
  reason: string;
}

export type StudioArtifactType =
  | 'notebook_guide'
  | 'podcast_overview'
  | 'quiz_flashcards'
  | 'slides_deck'
  | 'graphic_canvas'
  | 'video_storyboard';

export interface StudioSlide {
  title: string;
  bullets: string[];
  speakerNote?: string;
}

export interface StudioScene {
  index: number;
  durationSec: number;
  title: string;
  visualPrompt: string;
  narration: string;
  cameraMove: string;
}

export interface StudioArtifact {
  id: string;
  ownerId: string;
  type: StudioArtifactType;
  title: string;
  sourceDocumentIds?: string[];
  prompt: string;
  contentMarkdown: string;
  slides?: StudioSlide[];
  svgMarkup?: string;
  imageUrl?: string;
  scenes?: StudioScene[];
  hasAudio?: boolean;
  audioMimeType?: string;
  modelUsed: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateStatusInfo {
  appName: string;
  repositoryName: string;
  currentVersion: string;
  buildId: string;
  releaseChannel: UpdateChannel;
  runtimeTarget: 'web' | 'android-apk';
  updateAvailable: boolean;
  latestVersion: string;
  lastCheckedAt: string;
  remoteManifestConfigured: boolean;
  statusMessage: string;
  checksumSha256: string;
  apkPathwayReady: {
    versionedManifestApi: boolean;
    channelSwitching: boolean;
    rollbackNotesRecorded: boolean;
    nativeApkBinarySigned: boolean;
    playStorePublished: boolean;
  };
  changelog: Array<{
    version: string;
    date: string;
    channel: string;
    summary: string;
  }>;
}

export type IntegrationStage =
  | 'listed'
  | 'code_adapter'
  | 'provider_registered'
  | 'credential_captured'
  | 'authenticated'
  | 'e2e_verified';

export interface IntegrationEntry {
  id: string;
  name: string;
  category: 'Productivity' | 'Messaging' | 'Knowledge' | 'Workspace';
  description: string;
  currentStage: IntegrationStage;
  stages: Record<IntegrationStage, boolean>;
  userConnected: boolean;
  ownerActionRequired: string;
  officialFlow: string;
  billingNotice: string;
}

export interface AuditEntry {
  id: string;
  ownerId: string;
  action: string;
  actor: string;
  provider?: string;
  outcome: 'succeeded' | 'failed' | 'blocked' | 'paused' | 'cancelled' | 'info';
  detail: string;
  evidence?: string;
  timestamp: string;
}

export interface GapMatrixRow {
  area: string;
  requirement: string;
  status: 'implemented_and_tested' | 'web_sandbox_only' | 'blocked_owner_credential' | 'blocked_android_os' | 'deferred';
  evidence: string;
  remainingAction: string;
}

// ---------------------------------------------------------------------------
// RARE Autonomous Operating System & Multi-Agent Ecosystem Types
// ---------------------------------------------------------------------------
export type AgentDepartment =
  | 'management'
  | 'research'
  | 'development'
  | 'testing'
  | 'document'
  | 'device'
  | 'self_development';

export interface AgentDefinition {
  id: string;
  name: string;
  role: string;
  department: AgentDepartment;
  description: string;
  capabilities: string[];
  preferredCategory: TaskCategory;
  writeScope: string;
  canChallenge: boolean;
  isDynamic?: boolean;
}

export type MemoryCategory =
  | 'user_memory'
  | 'project_memory'
  | 'task_memory'
  | 'agent_working_memory'
  | 'technical_knowledge'
  | 'execution_history';

export interface MemoryEntry {
  id: string;
  ownerId: string;
  category: MemoryCategory;
  key: string;
  title: string;
  content: string;
  tags: string[];
  source: string;
  confidence: number;
  uncertainty?: string;
  projectId?: string;
  missionId?: string;
  createdAt: string;
  updatedAt: string;
}

export type MissionComplexity = 'simple' | 'moderate' | 'complex' | 'cross_department';

export type MissionStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'paused'
  | 'waiting_for_approval'
  | 'succeeded'
  | 'partially_completed'
  | 'failed'
  | 'cancelled';

export type NodeStatus =
  | 'pending'
  | 'blocked'
  | 'running'
  | 'reviewing'
  | 'revising'
  | 'succeeded'
  | 'failed'
  | 'skipped';

export type OrchestrationToolType =
  | 'research'
  | 'document'
  | 'spreadsheet'
  | 'slides'
  | 'project_code'
  | 'self_build'
  | 'device'
  | 'plugin'
  | 'qa_review'
  | 'synthesize'
  | 'analysis';

export interface QaCheckItem {
  name: string;
  passed: boolean;
  detail: string;
}

export interface NodeQaVerdict {
  passed: boolean;
  reviewerId: string;
  reviewerName: string;
  checks: QaCheckItem[];
  feedback?: string;
  checkedAt: string;
}

export interface OrchestrationNode {
  id: string;
  title: string;
  description: string;
  department: AgentDepartment;
  agentId: string;
  agentName: string;
  taskCategory: TaskCategory;
  toolType: OrchestrationToolType;
  dependsOn: string[];
  writeLocks: string[];
  inputContext?: Record<string, unknown>;
  status: NodeStatus;
  attempts: number;
  maxAttempts: number;
  modelUsed?: string;
  switchedFrom?: string;
  routeReason?: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  outputSummary?: string;
  outputData?: unknown;
  artifacts?: LinkedArtifactCard[];
  qaVerdict?: NodeQaVerdict;
  error?: string;
}

export interface AgentMessage {
  id: string;
  missionId: string;
  fromAgentId: string;
  fromAgentName: string;
  toAgentId: string;
  nodeId?: string;
  kind: 'finding' | 'handoff' | 'request_help' | 'challenge' | 'blocker' | 'qa_verdict' | 'redirect' | 'recovery';
  content: string;
  artifactIds?: string[];
  timestamp: string;
}

export interface MissionConflictRecord {
  id: string;
  resourceKey: string;
  requestedByNodeId: string;
  heldByNodeId: string;
  resolution: string;
  timestamp: string;
}

export interface MissionRun {
  id: string;
  ownerId: string;
  objective: string;
  complexity: MissionComplexity;
  teamStrategy: {
    summary: string;
    activeAgentIds: string[];
    dynamicAgentsSpawned: AgentDefinition[];
  };
  status: MissionStatus;
  approvalRequired?: {
    id: string;
    reason: string;
    riskLevel: 'medium' | 'high';
    actionSummary: string;
    resolved?: 'approved' | 'rejected';
    resolvedAt?: string;
  };
  nodes: OrchestrationNode[];
  messages: AgentMessage[];
  conflicts: MissionConflictRecord[];
  parallelBatches: string[][];
  memoryIdsUsed: string[];
  memoryIdsCreated: string[];
  finalSummary?: string;
  linkedArtifacts: LinkedArtifactCard[];
  qaOverallPassed?: boolean;
  qaReport?: {
    summary: string;
    totalChecks: number;
    passedChecks: number;
    issues: string[];
    verifiedAt: string;
  };
  redirectInstructions?: string[];
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface VerificationTestResult {
  id: string;
  code: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L';
  name: string;
  status: 'passed' | 'failed' | 'degraded';
  durationMs: number;
  summary: string;
  evidence: string;
  notes?: string;
}

export interface TestSuiteRun {
  id: string;
  ownerId: string;
  startedAt: string;
  completedAt: string;
  totalPassed: number;
  totalDegraded: number;
  totalFailed: number;
  results: VerificationTestResult[];
}

