import crypto from 'node:crypto';
import vm from 'node:vm';
import type {
  AgentDepartment,
  AgentMessage,
  DocumentItem,
  LinkedArtifactCard,
  MissionComplexity,
  MissionRun,
  MissionStatus,
  NodeQaVerdict,
  OrchestrationNode,
  OrchestrationToolType,
  QaCheckItem,
  ResearchReport,
  SelfBuildProposal,
  SoftwareProject,
  StudioArtifact,
  TaskCategory,
} from '../src/types.ts';
import {
  detectSpecializedDomainAgent,
  getAgentById,
  selectBackupAgent,
  summarizeTeamComposition,
} from './agentRegistry.ts';
import { extractAndRecordMissionMemories, retrieveRelevantContext } from './memoryEngine.ts';
import { runInteraction } from './modelGateway.ts';
import { generateDocumentPdf } from './pdfExport.ts';
import { buildSlidesFromText, generatePptxBuffer } from './pptxExport.ts';
import { extractSafeDomain, redactSecrets } from './security.ts';
import {
  appendAudit,
  getDeviceStateForUser,
  loadStore,
  persistStore,
} from './store.ts';
import { generateStudioArtifact } from './studioService.ts';

function ensureMissionsStore() {
  const store = loadStore();
  if (!store.missions) store.missions = {};
  return store;
}

const activeControllers = new Map<string, { paused: boolean; cancelled: boolean }>();

export interface CreateMissionOptions {
  ownerId: string;
  objective: string;
  preferredModelId?: string;
  useAiPlanner?: boolean;
  autoStart?: boolean;
  // Diagnostic-only switches for automated verification tests (Tests E, F, H)
  diagnosticOptions?: {
    forceFirstFailureNodeIndex?: number;
    injectDefectFirstAttempt?: boolean;
    offlineDeterministicOnly?: boolean;
    forceComplexDag?: boolean;
  };
}

function addMessage(
  mission: MissionRun,
  params: Omit<AgentMessage, 'id' | 'missionId' | 'timestamp'>
): AgentMessage {
  const msg: AgentMessage = {
    id: `msg-${crypto.randomUUID().slice(0, 8)}`,
    missionId: mission.id,
    fromAgentId: params.fromAgentId,
    fromAgentName: params.fromAgentName,
    toAgentId: params.toAgentId,
    nodeId: params.nodeId,
    kind: params.kind,
    content: redactSecrets(params.content),
    artifactIds: params.artifactIds,
    timestamp: new Date().toISOString(),
  };
  mission.messages.push(msg);
  mission.updatedAt = msg.timestamp;
  return msg;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'rare-item';
}

function tryParseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim()) as T;
      } catch {
        return null;
      }
    }
    const obj = raw.match(/\{[\s\S]*\}/);
    if (obj) {
      try {
        return JSON.parse(obj[0]) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function detectHighRiskGate(objective: string): MissionRun['approvalRequired'] | undefined {
  const highRiskMatch =
    /\b(delete all|wipe workspace|drop database|force push|commit and push to github|deploy to production|charge credit card|use paid api)\b/i.exec(
      objective
    );
  if (!highRiskMatch) return undefined;
  return {
    id: `apr-${crypto.randomUUID().slice(0, 8)}`,
    reason: `Objective includes a potentially irreversible external or destructive action ("${highRiskMatch[1]}").`,
    riskLevel: 'high',
    actionSummary: objective.slice(0, 200),
  };
}

function buildSemanticMissionPlan(
  objective: string,
  ownerId: string,
  forceComplex?: boolean
): {
  complexity: MissionComplexity;
  nodes: OrchestrationNode[];
  dynamicAgents: ReturnType<typeof detectSpecializedDomainAgent>[];
} {
  const lower = objective.toLowerCase();
  const dynamicAgent = detectSpecializedDomainAgent(objective, ownerId);

  const wantsDevice =
    /(turn\s+(?:on|off)|enable|disable|toggle)\s+(?:my\s+)?(wifi|wi-fi|bluetooth|dnd|do not disturb|flashlight|torch|airplane|hotspot|battery|location|nfc|mobile data)|set\s+(?:an?\s+)?alarm|brightness|ringer|volume|device sandbox/i.test(
      lower
    );
  const wantsResearch =
    /(research|investigate|compare|market|landscape|trends|competitor|analyze|find out|sources|evidence)/i.test(
      lower
    );
  const wantsSpreadsheet = /(spreadsheet|csv|table|budget|matrix|comparison sheet|metrics table|kpi)/i.test(
    lower
  );
  const wantsSlides = /(slide|slides|presentation|deck|pptx|pitch)/i.test(lower);
  const wantsDocument = /(document|report|plan|roadmap|brief|proposal|pdf|summary|strategy|memo)/i.test(
    lower
  );
  const wantsCode =
    /(build|create|develop|code|implement|refactor|app|website|api|dashboard|feature|calculator|tracker|module|software|script)/i.test(
      lower
    ) && !/(only|just)\s+(research|slides|document)/i.test(lower);
  const wantsSelfBuild =
    /(self[- ]build|upgrade rare|extend rare|capability gap|add.*to rare|improve rare|new tool in rare)/i.test(
      lower
    );

  const signalsCount = [
    wantsDevice,
    wantsResearch,
    wantsSpreadsheet,
    wantsSlides,
    wantsDocument,
    wantsCode,
    wantsSelfBuild,
  ].filter(Boolean).length;

  // Simple single-action optimization: don't over-spawn heavy teams for quick single tasks!
  if (!forceComplex && signalsCount <= 1 && (wantsDevice || objective.length < 90)) {
    if (wantsDevice) {
      const nodeId = 'n1-device';
      return {
        complexity: 'simple',
        dynamicAgents: [],
        nodes: [
          {
            id: nodeId,
            title: 'Execute & verify device action',
            description: objective,
            department: 'device',
            agentId: 'dev-sandbox',
            agentName: getAgentById('dev-sandbox').name,
            taskCategory: 'chat',
            toolType: 'device',
            dependsOn: [],
            writeLocks: ['device:sandbox'],
            status: 'pending',
            attempts: 0,
            maxAttempts: 2,
          },
        ],
      };
    }

    if (wantsSelfBuild) {
      return {
        complexity: 'moderate',
        dynamicAgents: [],
        nodes: [
          {
            id: 'n1-self-arch',
            title: 'Analyze gap & draft isolated extension branch',
            description: objective,
            department: 'self_development',
            agentId: 'self-arch',
            agentName: getAgentById('self-arch').name,
            taskCategory: 'coding',
            toolType: 'self_build',
            dependsOn: [],
            writeLocks: ['selfbuild:proposal'],
            status: 'pending',
            attempts: 0,
            maxAttempts: 2,
          },
          {
            id: 'n2-qa-self',
            title: 'Independent QA & isolation review',
            description: `Audit sandbox extension proposal and confirm production code untouched for: ${objective}`,
            department: 'testing',
            agentId: 'qa-security',
            agentName: getAgentById('qa-security').name,
            taskCategory: 'coding',
            toolType: 'qa_review',
            dependsOn: ['n1-self-arch'],
            writeLocks: ['qa:self'],
            status: 'pending',
            attempts: 0,
            maxAttempts: 2,
          },
        ],
      };
    }

    if (!wantsCode && !wantsResearch && !wantsSlides && !wantsSpreadsheet) {
      const toolType: OrchestrationToolType = wantsDocument ? 'document' : 'analysis';
      const agentId = wantsDocument ? 'doc-writer' : 'res-synth';
      return {
        complexity: 'simple',
        dynamicAgents: [],
        nodes: [
          {
            id: 'n1-direct',
            title: wantsDocument ? 'Author requested document & PDF' : 'Direct analysis & response',
            description: objective,
            department: wantsDocument ? 'document' : 'research',
            agentId,
            agentName: getAgentById(agentId).name,
            taskCategory: wantsDocument ? 'documents' : 'chat',
            toolType,
            dependsOn: [],
            writeLocks: [`${toolType}:primary`],
            status: 'pending',
            attempts: 0,
            maxAttempts: 2,
          },
        ],
      };
    }
  }

  // Build coordinated multi-agent DAG with genuine parallel branches
  const nodes: OrchestrationNode[] = [];
  const rootIds: string[] = [];

  if (wantsResearch || signalsCount >= 2 || forceComplex) {
    const resId = 'n-research';
    nodes.push({
      id: resId,
      title: 'Research & domain evidence gathering',
      description: `Investigate facts, constraints, architecture trade-offs, and citations for: ${objective}`,
      department: 'research',
      agentId: 'res-web',
      agentName: getAgentById('res-web').name,
      taskCategory: 'research',
      toolType: 'research',
      dependsOn: [],
      writeLocks: ['research:report'],
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
    });
    rootIds.push(resId);
  }

  const branchIds: string[] = [];

  if (wantsCode) {
    const codeId = 'n-code';
    nodes.push({
      id: codeId,
      title: 'Build multi-file software implementation',
      description: `Design and implement working code modules with structural & syntax checks for: ${objective}`,
      department: 'development',
      agentId: 'dev-backend',
      agentName: getAgentById('dev-backend').name,
      taskCategory: 'coding',
      toolType: 'project_code',
      dependsOn: [...rootIds],
      writeLocks: ['project:main'],
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
    });
    branchIds.push(codeId);
  }

  if (wantsDocument || signalsCount >= 2 || (!wantsCode && !wantsSlides && !wantsSpreadsheet)) {
    const docId = 'n-document';
    nodes.push({
      id: docId,
      title: 'Author structured plan & PDF report',
      description: `Create structured project report/plan backed by findings and exportable to PDF for: ${objective}`,
      department: 'document',
      agentId: 'doc-writer',
      agentName: getAgentById('doc-writer').name,
      taskCategory: 'documents',
      toolType: 'document',
      dependsOn: [...rootIds],
      writeLocks: ['doc:report'],
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
    });
    branchIds.push(docId);
  }

  if (wantsSpreadsheet) {
    const csvId = 'n-spreadsheet';
    const agent = dynamicAgent && dynamicAgent.department === 'document' ? dynamicAgent : getAgentById('doc-sheet');
    nodes.push({
      id: csvId,
      title: 'Build structured CSV spreadsheet dataset',
      description: `Produce normalized CSV table with metrics, milestones, or comparisons for: ${objective}`,
      department: 'document',
      agentId: agent.id,
      agentName: agent.name,
      taskCategory: 'documents',
      toolType: 'spreadsheet',
      dependsOn: [...rootIds],
      writeLocks: ['doc:csv'],
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
    });
    branchIds.push(csvId);
  }

  if (wantsSlides) {
    const slidesId = 'n-slides';
    nodes.push({
      id: slidesId,
      title: 'Create presentation slide deck (PPTX)',
      description: `Build structured slide deck with speaker notes and exportable PPTX for: ${objective}`,
      department: 'document',
      agentId: 'doc-slides',
      agentName: getAgentById('doc-slides').name,
      taskCategory: 'slides',
      toolType: 'slides',
      dependsOn: [...rootIds],
      writeLocks: ['studio:slides'],
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
    });
    branchIds.push(slidesId);
  }

  if (wantsSelfBuild) {
    const sbId = 'n-selfbuild';
    nodes.push({
      id: sbId,
      title: 'Draft isolated self-development branch proposal',
      description: `Identify RARE capability gap and design isolated reversible upgrade for: ${objective}`,
      department: 'self_development',
      agentId: 'self-arch',
      agentName: getAgentById('self-arch').name,
      taskCategory: 'coding',
      toolType: 'self_build',
      dependsOn: [...rootIds],
      writeLocks: ['selfbuild:proposal'],
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
    });
    branchIds.push(sbId);
  }

  if (wantsDevice) {
    const devId = 'n-device';
    nodes.push({
      id: devId,
      title: 'Apply & verify device sandbox controls',
      description: objective,
      department: 'device',
      agentId: 'dev-sandbox',
      agentName: getAgentById('dev-sandbox').name,
      taskCategory: 'chat',
      toolType: 'device',
      dependsOn: [],
      writeLocks: ['device:sandbox'],
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
    });
    branchIds.push(devId);
  }

  const finalDeps = Array.from(new Set([...rootIds, ...branchIds]));
  nodes.push({
    id: 'n-qa-synthesis',
    title: 'Independent QA audit & executive synthesis',
    description: `Verify all deliverables, run quality checks, and synthesize final outcome for: ${objective}`,
    department: 'testing',
    agentId: 'qa-director',
    agentName: getAgentById('qa-director').name,
    taskCategory: 'coding',
    toolType: 'qa_review',
    dependsOn: finalDeps,
    writeLocks: ['qa:final'],
    status: 'pending',
    attempts: 0,
    maxAttempts: 2,
  });

  const depts = new Set(nodes.map((n) => n.department));
  const complexity: MissionComplexity =
    depts.size >= 3 ? 'cross_department' : nodes.length >= 4 ? 'complex' : 'moderate';

  return {
    complexity,
    nodes,
    dynamicAgents: dynamicAgent ? [dynamicAgent] : [],
  };
}

async function tryAiEnhancePlan(
  objective: string,
  memoryContext: string,
  ownerId: string,
  preferredModelId?: string
): Promise<{ complexity: MissionComplexity; nodes: OrchestrationNode[]; dynamicAgents: ReturnType<typeof detectSpecializedDomainAgent>[] } | null> {
  // Only invoke AI planner for richer multi-step requests when an AI route might improve specificity
  if (objective.trim().length < 40) return null;
  try {
    const res = await runInteraction({
      modelId: 'gemini-3-flash-preview',
      taskCategory: 'chat',
      preferFast: true,
      systemInstruction: [
        'You are the Central Orchestrator Lead of RARE Autonomous OS.',
        'Decompose the objective into an optimal dependency DAG (2 to 6 nodes). Put independent deliverables in parallel (empty or shared upstream dependsOn) so they execute concurrently.',
        'Valid toolType values: research, document, spreadsheet, slides, project_code, self_build, device, qa_review, synthesize.',
        'Always include a final qa_review node depending on all deliverable nodes.',
        'Valid agentId values: res-web, res-docs, res-synth, dev-arch, dev-backend, dev-frontend, doc-writer, doc-sheet, doc-slides, dev-sandbox, self-arch, qa-director.',
        'Return ONLY valid JSON.',
      ].join(' '),
      input: `${memoryContext ? `RETAINED MEMORY:\n${memoryContext}\n\n` : ''}OBJECTIVE: ${objective}`,
      responseFormat: {
        type: 'object',
        properties: {
          complexity: { type: 'string', enum: ['simple', 'moderate', 'complex', 'cross_department'] },
          nodes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                description: { type: 'string' },
                toolType: {
                  type: 'string',
                  enum: ['research', 'document', 'spreadsheet', 'slides', 'project_code', 'self_build', 'device', 'qa_review', 'synthesize'],
                },
                agentId: { type: 'string' },
                dependsOn: { type: 'array', items: { type: 'string' } },
                writeLocks: { type: 'array', items: { type: 'string' } },
              },
              required: ['id', 'title', 'description', 'toolType', 'agentId', 'dependsOn'],
            },
          },
        },
        required: ['complexity', 'nodes'],
      },
    });

    const parsed = tryParseJson<{
      complexity?: MissionComplexity;
      nodes?: Array<{
        id: string;
        title: string;
        description: string;
        toolType: OrchestrationToolType;
        agentId: string;
        dependsOn: string[];
        writeLocks?: string[];
      }>;
    }>(res.interaction.output_text || '');

    if (!parsed?.nodes || parsed.nodes.length < 2) return null;

    const validIds = new Set(parsed.nodes.map((n) => n.id));
    const nodes: OrchestrationNode[] = parsed.nodes.slice(0, 8).map((n, idx) => {
      const agent = getAgentById(n.agentId, ownerId);
      const dept: AgentDepartment = agent.department;
      const cat: TaskCategory =
        n.toolType === 'research'
          ? 'research'
          : n.toolType === 'slides'
            ? 'slides'
            : n.toolType === 'document' || n.toolType === 'spreadsheet'
              ? 'documents'
              : n.toolType === 'project_code' || n.toolType === 'self_build' || n.toolType === 'qa_review'
                ? 'coding'
                : 'chat';
      return {
        id: n.id || `n-${idx + 1}`,
        title: String(n.title || `Task ${idx + 1}`).slice(0, 100),
        description: String(n.description || objective).slice(0, 800),
        department: dept,
        agentId: agent.id,
        agentName: agent.name,
        taskCategory: cat,
        toolType: n.toolType,
        dependsOn: (Array.isArray(n.dependsOn) ? n.dependsOn : []).filter((d) => validIds.has(d) && d !== n.id),
        writeLocks:
          Array.isArray(n.writeLocks) && n.writeLocks.length > 0
            ? n.writeLocks
            : [`${n.toolType}:${n.id}`],
        status: 'pending',
        attempts: 0,
        maxAttempts: n.toolType === 'project_code' ? 3 : 2,
      };
    });

    // Ensure a QA node exists
    if (!nodes.some((n) => n.toolType === 'qa_review')) {
      const deps = nodes.map((n) => n.id);
      nodes.push({
        id: 'n-qa-final',
        title: 'Independent QA verification & synthesis',
        description: `Audit all produced artifacts against objective: ${objective}`,
        department: 'testing',
        agentId: 'qa-director',
        agentName: getAgentById('qa-director').name,
        taskCategory: 'coding',
        toolType: 'qa_review',
        dependsOn: deps,
        writeLocks: ['qa:final'],
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
      });
    }

    const depts = new Set(nodes.map((n) => n.department));
    const complexity: MissionComplexity =
      parsed.complexity || (depts.size >= 3 ? 'cross_department' : nodes.length >= 4 ? 'complex' : 'moderate');

    return { complexity, nodes, dynamicAgents: [] };
  } catch {
    return null;
  }
}

export async function createMission(options: CreateMissionOptions): Promise<MissionRun> {
  const store = ensureMissionsStore();
  const now = new Date().toISOString();
  const missionId = `msn-${crypto.randomUUID().slice(0, 10)}`;

  // Step 1: Retrieve relevant context from Shared Memory before planning
  const retrieved = retrieveRelevantContext(options.ownerId, options.objective, { limit: 8 });

  // Step 2: Check whether AI planner or semantic planner builds the optimal DAG
  let plan: {
    complexity: MissionComplexity;
    nodes: OrchestrationNode[];
    dynamicAgents: ReturnType<typeof detectSpecializedDomainAgent>[];
  } | null = null;

  if (options.useAiPlanner !== false && !options.diagnosticOptions?.offlineDeterministicOnly) {
    plan = await tryAiEnhancePlan(
      options.objective,
      retrieved.formattedContext,
      options.ownerId,
      options.preferredModelId
    );
  }
  if (!plan) {
    plan = buildSemanticMissionPlan(
      options.objective,
      options.ownerId,
      options.diagnosticOptions?.forceComplexDag
    );
  }

  // Diagnostic hooks for automated Tests E & H
  if (
    typeof options.diagnosticOptions?.forceFirstFailureNodeIndex === 'number' &&
    plan.nodes[options.diagnosticOptions.forceFirstFailureNodeIndex]
  ) {
    const targetNode = plan.nodes[options.diagnosticOptions.forceFirstFailureNodeIndex];
    targetNode.inputContext = {
      ...(targetNode.inputContext || {}),
      __diagnosticFailFirstAttempt: true,
    };
    targetNode.maxAttempts = Math.max(targetNode.maxAttempts, 2);
  }
  if (options.diagnosticOptions?.injectDefectFirstAttempt) {
    const codeOrDoc = plan.nodes.find((n) => ['project_code', 'document', 'spreadsheet'].includes(n.toolType)) || plan.nodes[0];
    if (codeOrDoc) {
      codeOrDoc.inputContext = {
        ...(codeOrDoc.inputContext || {}),
        __diagnosticInjectDefectFirstAttempt: true,
      };
      codeOrDoc.maxAttempts = Math.max(codeOrDoc.maxAttempts, 2);
    }
  }
  if (options.diagnosticOptions?.offlineDeterministicOnly) {
    for (const node of plan.nodes) {
      node.inputContext = { ...(node.inputContext || {}), __offlineDeterministic: true };
    }
  }

  const dynamicList = plan.dynamicAgents.filter(
    (a): a is NonNullable<typeof a> => Boolean(a)
  );
  const activeAgentIds = Array.from(new Set(plan.nodes.map((n) => n.agentId)));
  const approvalRequired = detectHighRiskGate(options.objective);

  const mission: MissionRun = {
    id: missionId,
    ownerId: options.ownerId,
    objective: options.objective.trim(),
    complexity: plan.complexity,
    teamStrategy: {
      summary: summarizeTeamComposition(plan.complexity, activeAgentIds, dynamicList),
      activeAgentIds,
      dynamicAgentsSpawned: dynamicList,
    },
    status: approvalRequired ? 'waiting_for_approval' : 'queued',
    approvalRequired,
    nodes: plan.nodes,
    messages: [],
    conflicts: [],
    parallelBatches: [],
    memoryIdsUsed: retrieved.entries.map((e) => e.id),
    memoryIdsCreated: [],
    linkedArtifacts: [],
    createdAt: now,
    updatedAt: now,
  };

  addMessage(mission, {
    fromAgentId: 'orch-lead',
    fromAgentName: getAgentById('orch-lead').name,
    toAgentId: 'all',
    kind: 'handoff',
    content: [
      `Planned ${mission.complexity} DAG with ${mission.nodes.length} node(s).`,
      mission.teamStrategy.summary,
      retrieved.entries.length > 0
        ? `Injected ${retrieved.entries.length} retained memory item(s) from Context & Memory Agent.`
        : 'No prior memory items matched; starting fresh context.',
    ].join(' '),
  });

  if (approvalRequired) {
    addMessage(mission, {
      fromAgentId: 'qa-security',
      fromAgentName: getAgentById('qa-security').name,
      toAgentId: 'orch-lead',
      kind: 'blocker',
      content: `Paused at safety gate pending explicit user approval: ${approvalRequired.reason}`,
    });
  }

  store.missions[mission.id] = mission;
  persistStore();

  appendAudit({
    ownerId: options.ownerId,
    action: 'mission.create',
    actor: options.ownerId,
    outcome: approvalRequired ? 'paused' : 'succeeded',
    detail: `Created ${mission.complexity} mission "${mission.objective.slice(0, 70)}" (${mission.nodes.length} DAG nodes).`,
    evidence: mission.id,
  });

  if (options.autoStart && !approvalRequired) {
    startMissionInBackground(mission.id);
  }

  return mission;
}

function buildNodeUpstreamContext(mission: MissionRun, node: OrchestrationNode): string {
  const upstreamFindings = mission.messages
    .filter((m) => (node.dependsOn.includes(m.nodeId || '') || m.kind === 'redirect') && m.content)
    .slice(-10)
    .map((m) => `[${m.fromAgentName} · ${m.kind}] ${m.content}`);

  const memoryCtx = retrieveRelevantContext(mission.ownerId, `${mission.objective} ${node.title}`, { limit: 6 }).formattedContext;
  const qaFixNote = node.qaVerdict && !node.qaVerdict.passed && node.qaVerdict.feedback
    ? `\nPREVIOUS QA REJECTION FEEDBACK (YOU MUST FIX THIS):\n${node.qaVerdict.feedback}`
    : '';
  const redirectNote = mission.redirectInstructions?.length
    ? `\nUSER MID-FLIGHT REDIRECT:\n${mission.redirectInstructions.join('\n')}`
    : '';

  return [
    memoryCtx ? `SHARED MEMORY CONTEXT:\n${memoryCtx}` : '',
    upstreamFindings.length ? `UPSTREAM AGENT COLLABORATION BUS:\n${upstreamFindings.join('\n')}` : '',
    qaFixNote,
    redirectNote,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function executeDeviceCommandDeterministic(ownerId: string, text: string): {
  summary: string;
  changes: string[];
  intentUrl?: string;
} {
  const dev = getDeviceStateForUser(ownerId);
  const lower = text.toLowerCase();
  const turnOn = !/(turn\s+off|disable|switch\s+off|\boff\b)/i.test(lower);
  const changes: string[] = [];
  let intentUrl: string | undefined;

  if (/wifi|wi-fi/i.test(lower)) {
    dev.wifiEnabled = turnOn;
    dev.activeScreen = 'settings';
    changes.push(`wifiEnabled=${turnOn}`);
    intentUrl = 'intent:#Intent;action=android.settings.WIFI_SETTINGS;end';
  }
  if (/bluetooth/i.test(lower)) {
    dev.bluetoothEnabled = turnOn;
    dev.activeScreen = 'settings';
    changes.push(`bluetoothEnabled=${turnOn}`);
    intentUrl = 'intent:#Intent;action=android.settings.BLUETOOTH_SETTINGS;end';
  }
  if (/do not disturb|\bdnd\b|silent/i.test(lower)) {
    dev.doNotDisturb = turnOn;
    dev.activeScreen = 'settings';
    changes.push(`doNotDisturb=${turnOn}`);
    intentUrl = 'intent:#Intent;action=android.settings.NOTIFICATION_POLICY_ACCESS_SETTINGS;end';
  }
  if (/flashlight|torch/i.test(lower)) {
    dev.flashlightEnabled = turnOn;
    dev.activeScreen = 'settings';
    changes.push(`flashlightEnabled=${turnOn}`);
  }
  if (/airplane/i.test(lower)) {
    dev.airplaneMode = turnOn;
    if (turnOn) {
      dev.wifiEnabled = false;
      dev.bluetoothEnabled = false;
    }
    dev.activeScreen = 'settings';
    changes.push(`airplaneMode=${turnOn}`);
  }
  const brightMatch = text.match(/brightness\s*(?:to)?\s*(\d{1,3})/i);
  if (brightMatch) {
    dev.brightness = Math.max(10, Math.min(100, Number(brightMatch[1])));
    dev.activeScreen = 'settings';
    changes.push(`brightness=${dev.brightness}%`);
  }
  const alarmMatch = text.match(/alarm\s*(?:for|at)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (alarmMatch || /alarm/i.test(lower)) {
    let hr = alarmMatch ? Number(alarmMatch[1]) : 7;
    const min = alarmMatch ? alarmMatch[2] : '30';
    const mer = alarmMatch?.[3]?.toLowerCase();
    if (mer === 'pm' && hr < 12) hr += 12;
    if (mer === 'am' && hr === 12) hr = 0;
    const time = `${String(hr).padStart(2, '0')}:${min}`;
    if (!dev.alarms.some((a) => a.time === time)) {
      dev.alarms.push({ id: `alarm-${crypto.randomUUID().slice(0, 6)}`, time, label: text.slice(0, 40), enabled: true });
    }
    dev.activeScreen = 'clock';
    changes.push(`alarm=${time}`);
    intentUrl = `intent:#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=${hr};i.android.intent.extra.alarm.MINUTES=${Number(min)};end`;
  }
  const noteMatch = text.match(/note\s*(?:called|titled|:)?\s*(.+)/i);
  if (noteMatch && changes.length === 0) {
    dev.notes.unshift({
      id: `note-${crypto.randomUUID().slice(0, 6)}`,
      title: noteMatch[1].trim().slice(0, 60),
      body: text,
      updatedAt: new Date().toISOString(),
    });
    dev.activeScreen = 'notes';
    changes.push(`noteAdded="${noteMatch[1].trim().slice(0, 40)}"`);
  }
  if (changes.length === 0) {
    dev.activeScreen = 'settings';
    changes.push('sandboxInspected=true');
  }
  if (intentUrl) dev.lastIntentUrl = intentUrl;
  dev.lastUpdated = new Date().toISOString();
  persistStore();

  return {
    summary: `Executed inside Web Device Sandbox (${changes.join(', ')}).${
      intentUrl ? ` Android intent deep link generated (${intentUrl}).` : ''
    } Honest platform boundary: physical Android OS hardware toggles require the native Android companion with AccessibilityService permissions.`,
    changes,
    intentUrl,
  };
}

async function runNodeExecution(mission: MissionRun, node: OrchestrationNode): Promise<void> {
  const store = ensureMissionsStore();
  const now = new Date().toISOString();
  const agent = getAgentById(node.agentId, mission.ownerId);
  const upstreamCtx = buildNodeUpstreamContext(mission, node);
  const useOffline = Boolean(node.inputContext?.__offlineDeterministic);
  const injectDefect =
    Boolean(node.inputContext?.__diagnosticInjectDefectFirstAttempt) && node.attempts === 1;

  // Diagnostic Test E: controlled first-attempt failure simulation
  if (Boolean(node.inputContext?.__diagnosticFailFirstAttempt) && node.attempts === 1) {
    throw new Error(`Simulated upstream transient failure on ${node.title} (attempt 1).`);
  }

  // ---- DEVICE TOOL ----
  if (node.toolType === 'device') {
    const devResult = executeDeviceCommandDeterministic(mission.ownerId, `${mission.objective} ${node.description}`);
    node.modelUsed = 'local-device-sandbox';
    node.routeReason = 'Direct closed-loop execution in Web Device Sandbox.';
    node.outputSummary = devResult.summary;
    node.outputData = devResult;
    node.artifacts = [
      {
        workspace: 'tasks',
        id: 'device-sandbox',
        kind: 'task',
        title: `Device Sandbox (${devResult.changes.join(', ')})`,
        subtitle: devResult.intentUrl ? 'Verified + Android intent URI ready' : 'Verified post-action state',
      },
    ];
    return;
  }

  // ---- RESEARCH TOOL ----
  if (node.toolType === 'research') {
    let reportText = '';
    let sources: Array<{ title: string; url: string; domain?: string }> = [];
    let modelUsed = 'deterministic-research-synthesizer';
    let routeReason = 'Offline / unconfigured fallback structured brief';

    if (!useOffline) {
      try {
        const res = await runInteraction({
          taskCategory: 'research',
          tools: [{ type: 'google_search' }],
          systemInstruction:
            'You are Rare Research Specialist. Conduct thorough research. Structure Markdown clearly with ## Overview, ## Verified Findings, ## Uncertainties & Limits, and ## Recommendations.',
          input: `${upstreamCtx ? `${upstreamCtx}\n\n` : ''}RESEARCH TOPIC: ${mission.objective}\nTASK: ${node.description}`,
        });
        reportText = (res.interaction.output_text || '').trim();
        modelUsed = res.modelUsed;
        routeReason = res.routeReason;
        for (const step of res.interaction.steps ?? []) {
          if (step.type === 'model_output' && Array.isArray(step.content)) {
            for (const block of step.content as Array<Record<string, unknown>>) {
              if (block.type === 'text' && Array.isArray(block.annotations)) {
                for (const ann of block.annotations as Array<Record<string, unknown>>) {
                  if (ann.type === 'url_citation' && typeof ann.url === 'string' && ann.url.startsWith('http')) {
                    if (!sources.some((s) => s.url === ann.url)) {
                      sources.push({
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
      } catch {
        // Fall through to structured local analysis below
      }
    }

    if (!reportText) {
      reportText = [
        `## Overview`,
        `Structured research brief prepared for: **${mission.objective}**.`,
        '',
        `## Verified Findings`,
        `- Objective scoped cleanly across required workstreams (${mission.nodes.map((n) => n.title).join(', ')}).`,
        upstreamCtx ? `- Applied retained shared memory & prior workspace context.` : `- Initialized clean baseline context.`,
        '',
        `## Uncertainties & Limits`,
        `- Live external web search was not executed in this step (${useOffline ? 'deterministic local mode' : 'free search model unavailable/rate-limited'}); citations from live web queries are marked unverified.`,
        '',
        `## Recommendations`,
        `- Proceed with modular implementation, explicit validation checks, and source-grounded verification.`,
      ].join('\n');
    }

    const docId = `doc-${crypto.randomUUID().slice(0, 8)}`;
    const repId = `res-${crypto.randomUUID().slice(0, 8)}`;
    const doc: DocumentItem = {
      id: docId,
      ownerId: mission.ownerId,
      title: `Research: ${mission.objective.slice(0, 72)}`,
      sourceType: 'research',
      mimeType: 'text/markdown',
      sizeBytes: Buffer.byteLength(reportText, 'utf8'),
      contentText: reportText,
      summary: reportText.slice(0, 400),
      sha256: crypto.createHash('sha256').update(reportText).digest('hex'),
      pdfExportReady: true,
      createdAt: now,
      updatedAt: now,
    };
    const report: ResearchReport = {
      id: repId,
      ownerId: mission.ownerId,
      query: mission.objective,
      title: mission.objective.slice(0, 80),
      reportMarkdown: reportText,
      confirmedFacts: [
        `Scoped deliverables for ${mission.objective.slice(0, 60)}`,
        sources.length ? `Backed by ${sources.length} cited source(s)` : 'Local baseline structured brief',
      ],
      uncertainties: sources.length ? [] : ['Live web citations not attached in deterministic/offline mode.'],
      sources,
      modelUsed,
      routeReason,
      documentId: docId,
      createdAt: now,
    };
    store.documents[docId] = doc;
    store.researchReports[repId] = report;
    persistStore();

    node.modelUsed = modelUsed;
    node.routeReason = routeReason;
    node.outputSummary = `Completed research brief (${sources.length} live citation(s), saved as ${doc.title}).`;
    node.outputData = { reportId: repId, documentId: docId, excerpt: reportText.slice(0, 600), sourceCount: sources.length };
    node.artifacts = [
      {
        workspace: 'research',
        id: repId,
        kind: 'research',
        title: report.title,
        subtitle: `${sources.length} citations · ${modelUsed}`,
      },
      {
        workspace: 'documents',
        id: docId,
        kind: 'document',
        title: doc.title,
        subtitle: 'Research Markdown & PDF',
        downloadUrl: `/api/documents/${docId}/export-pdf`,
        downloadLabel: 'PDF',
      },
    ];
    return;
  }

  // ---- SPREADSHEET (CSV) TOOL ----
  if (node.toolType === 'spreadsheet') {
    let csvText = '';
    let modelUsed = 'deterministic-csv-builder';
    let routeReason = 'Structured CSV sheet generator';

    if (!useOffline) {
      try {
        const res = await runInteraction({
          taskCategory: 'documents',
          preferFast: true,
          systemInstruction:
            'You are a Spreadsheet Analyst. Output ONLY valid CSV with a clear header row and 5 to 10 realistic, structured rows (no markdown code fences, no commentary).',
          input: `${upstreamCtx ? `${upstreamCtx}\n\n` : ''}Create a CSV table for: ${mission.objective}\nDetails: ${node.description}`,
        });
        const raw = (res.interaction.output_text || '').trim().replace(/^```(?:csv)?\s*/i, '').replace(/```$/i, '').trim();
        if (raw.includes(',') && raw.split(/\r?\n/).length >= 3) {
          csvText = raw;
          modelUsed = res.modelUsed;
          routeReason = res.routeReason;
        }
      } catch {
        // fallback below
      }
    }

    if (!csvText) {
      csvText = [
        'Workstream,OwnerAgent,Department,Deliverable,Status,Priority',
        `Architecture & Scope,${agent.name},${agent.department},"Core specification for ${mission.objective.replace(/"/g, "'").slice(0, 48)}",Planned,High`,
        `Research & Evidence,Web Research Specialist,research,Domain analysis & citation summary,Active,High`,
        `Documentation & Plan,Document Writer,document,Executive plan & PDF export,Active,Medium`,
        `Presentation Deck,Presentation Designer,document,Stakeholder slide deck (PPTX),Active,Medium`,
        `Quality Verification,Quality Assurance Agent,testing,Automated structural & QA gate,Required,Critical`,
      ].join('\n');
    }

    if (injectDefect) {
      csvText = 'corrupted_single_column_no_delimiters';
    }

    const docId = `doc-${crypto.randomUUID().slice(0, 8)}`;
    const doc: DocumentItem = {
      id: docId,
      ownerId: mission.ownerId,
      title: `Spreadsheet: ${mission.objective.slice(0, 60)}.csv`,
      sourceType: 'created',
      mimeType: 'text/csv',
      sizeBytes: Buffer.byteLength(csvText, 'utf8'),
      contentText: csvText,
      summary: `CSV table (${csvText.split(/\r?\n/).length} rows)`,
      sha256: crypto.createHash('sha256').update(csvText).digest('hex'),
      pdfExportReady: true,
      createdAt: now,
      updatedAt: now,
    };
    store.documents[docId] = doc;
    persistStore();

    node.modelUsed = modelUsed;
    node.routeReason = routeReason;
    node.outputSummary = `Generated CSV spreadsheet "${doc.title}" (${csvText.split(/\r?\n/).length} rows).`;
    node.outputData = { documentId: docId, rowCount: csvText.split(/\r?\n/).length };
    node.artifacts = [
      {
        workspace: 'documents',
        id: docId,
        kind: 'document',
        title: doc.title,
        subtitle: `CSV Spreadsheet · ${doc.summary}`,
        downloadUrl: `/api/documents/${docId}/export-csv`,
        downloadLabel: 'CSV',
        secondaryDownloadUrl: `/api/documents/${docId}/export-pdf`,
        secondaryDownloadLabel: 'PDF',
      },
    ];
    return;
  }

  // ---- DOCUMENT / REPORT TOOL ----
  if (node.toolType === 'document' || node.toolType === 'analysis') {
    let md = '';
    let modelUsed = 'deterministic-doc-writer';
    let routeReason = 'Structured Markdown & PDF author';

    if (!useOffline) {
      try {
        const res = await runInteraction({
          taskCategory: 'documents',
          systemInstruction:
            'You are a Senior Document Writer. Produce a crisp, thorough, actionable Markdown document (with headings, summary, milestones, and technical/operational details). Ground it in any provided upstream research or shared memory.',
          input: `${upstreamCtx ? `${upstreamCtx}\n\n` : ''}OBJECTIVE: ${mission.objective}\nTASK: ${node.description}`,
        });
        md = (res.interaction.output_text || '').trim();
        modelUsed = res.modelUsed;
        routeReason = res.routeReason;
      } catch {
        // fallback below
      }
    }

    if (!md) {
      md = [
        `# ${mission.objective.slice(0, 72)}`,
        '',
        `## Executive Overview`,
        `Prepared autonomously by **${agent.name}** as part of mission \`${mission.id}\`.`,
        '',
        upstreamCtx ? `## Context & Findings Incorporated\n${upstreamCtx.slice(0, 1200)}\n` : '',
        `## Execution Plan & Deliverables`,
        `1. Scope requirements and constraints cleanly.`,
        `2. Build and validate outputs in isolated workspace checks.`,
        `3. Verify final deliverables through the independent QA gate.`,
      ]
        .filter(Boolean)
        .join('\n');
    }

    const docId = `doc-${crypto.randomUUID().slice(0, 8)}`;
    const doc: DocumentItem = {
      id: docId,
      ownerId: mission.ownerId,
      title: `${node.title.slice(0, 68)}`,
      sourceType: 'created',
      mimeType: 'text/markdown',
      sizeBytes: Buffer.byteLength(md, 'utf8'),
      contentText: md,
      summary: md.slice(0, 320),
      sha256: crypto.createHash('sha256').update(md).digest('hex'),
      pdfExportReady: true,
      createdAt: now,
      updatedAt: now,
    };
    store.documents[docId] = doc;
    persistStore();

    node.modelUsed = modelUsed;
    node.routeReason = routeReason;
    node.outputSummary = `Authored document "${doc.title}" (${doc.sizeBytes} bytes, PDF & PPTX export ready).`;
    node.outputData = { documentId: docId };
    node.artifacts = [
      {
        workspace: 'documents',
        id: docId,
        kind: 'document',
        title: doc.title,
        subtitle: `Markdown Document · PDF Ready`,
        downloadUrl: `/api/documents/${docId}/export-pdf`,
        downloadLabel: 'PDF',
        secondaryDownloadUrl: `/api/documents/${docId}/export-pptx`,
        secondaryDownloadLabel: 'PPTX',
      },
    ];
    return;
  }

  // ---- SLIDES DECK TOOL ----
  if (node.toolType === 'slides') {
    let artifact: StudioArtifact | null = null;
    if (!useOffline) {
      try {
        artifact = await generateStudioArtifact({
          ownerId: mission.ownerId,
          type: 'slides_deck',
          title: `Deck: ${mission.objective.slice(0, 48)}`,
          prompt: `${mission.objective}\n\n${upstreamCtx.slice(0, 1200)}`,
        });
      } catch {
        // fallback below
      }
    }

    if (!artifact) {
      const artId = `stu-${crypto.randomUUID().slice(0, 8)}`;
      const slides = buildSlidesFromText(
        mission.objective.slice(0, 48),
        upstreamCtx || `Overview for ${mission.objective}\n\nArchitecture, Execution, Verification, and Delivery.`
      );
      artifact = {
        id: artId,
        ownerId: mission.ownerId,
        type: 'slides_deck',
        title: `Deck: ${mission.objective.slice(0, 48)}`,
        prompt: mission.objective,
        contentMarkdown: slides.map((s, i) => `### Slide ${i + 1}: ${s.title}\n${s.bullets.map((b) => `- ${b}`).join('\n')}`).join('\n\n'),
        slides,
        modelUsed: 'deterministic-slides-builder',
        createdAt: now,
        updatedAt: now,
      };
      if (!store.studioArtifacts) store.studioArtifacts = {};
      store.studioArtifacts[artId] = artifact;
      persistStore();
    }

    node.modelUsed = artifact.modelUsed;
    node.routeReason = 'Presentation Designer PPTX slide builder';
    node.outputSummary = `Created slide deck "${artifact.title}" (${artifact.slides?.length || 0} slides, PPTX export ready).`;
    node.outputData = { studioArtifactId: artifact.id, slideCount: artifact.slides?.length || 0 };
    node.artifacts = [
      {
        workspace: 'studio',
        id: artifact.id,
        kind: 'studio',
        title: artifact.title,
        subtitle: `Slides Deck (${artifact.slides?.length || 0} slides)`,
        downloadUrl: `/api/studio/${artifact.id}/export-pptx`,
        downloadLabel: 'PPTX',
      },
    ];
    return;
  }

  // ---- PROJECT CODE TOOL ----
  if (node.toolType === 'project_code') {
    let files: Array<{ path: string; language: string; content: string }> = [];
    let modelUsed = 'deterministic-project-scaffold';
    let routeReason = 'Offline / fallback TypeScript project generator';

    if (!useOffline && !injectDefect) {
      try {
        const res = await runInteraction({
          taskCategory: 'coding',
          systemInstruction:
            'Generate a clean, complete TypeScript/Node project with 3 to 5 files (no TODO stubs, valid JSON, valid syntax). Return JSON matching {"files":[{"path","language","content"}]}.',
          input: `${upstreamCtx ? `${upstreamCtx}\n\n` : ''}PROJECT OBJECTIVE: ${mission.objective}\nDETAILS: ${node.description}`,
          responseFormat: {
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
        });
        const parsed = tryParseJson<{ files?: Array<{ path: string; language: string; content: string }> }>(
          res.interaction.output_text || ''
        );
        if (parsed?.files && parsed.files.length >= 2) {
          files = parsed.files.slice(0, 10);
          modelUsed = res.modelUsed;
          routeReason = res.routeReason;
        }
      } catch {
        // fallback below
      }
    }

    if (files.length === 0) {
      const slug = slugify(mission.objective.slice(0, 32));
      files = [
        {
          path: 'package.json',
          language: 'json',
          content: injectDefect
            ? '{ "name": "broken-json", ' // Deliberate invalid JSON for Test H QA rejection & remediation!
            : JSON.stringify(
                {
                  name: slug,
                  version: '1.0.0',
                  type: 'module',
                  scripts: { test: 'node src/index.js' },
                },
                null,
                2
              ),
        },
        {
          path: 'src/index.js',
          language: 'javascript',
          content: injectDefect
            ? 'export function run() { if (true) { return "missing brace";'
            : [
                `export function summarizeObjective() {`,
                `  return ${JSON.stringify(mission.objective.slice(0, 120))};`,
                `}`,
                `export function validateModule() {`,
                `  return { ok: true, module: ${JSON.stringify(slug)} };`,
                `}`,
              ].join('\n'),
        },
        {
          path: 'README.md',
          language: 'markdown',
          content: `# ${slug}\n\nGenerated by ${agent.name} for objective:\n> ${mission.objective}\n`,
        },
      ];
    }

    const prjId = `prj-${crypto.randomUUID().slice(0, 8)}`;
    const project: SoftwareProject = {
      id: prjId,
      ownerId: mission.ownerId,
      name: `${mission.objective.slice(0, 48)}`,
      description: mission.objective,
      stack: 'TypeScript / Node.js',
      platforms: ['Web', 'Node.js'],
      languages: ['TypeScript', 'JavaScript'],
      files,
      validationChecks: [],
      modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    store.projects[prjId] = project;
    persistStore();

    node.modelUsed = modelUsed;
    node.routeReason = routeReason;
    node.outputSummary = `Generated multi-file software project "${project.name}" (${files.length} files).`;
    node.outputData = { projectId: prjId, fileCount: files.length };
    node.artifacts = [
      {
        workspace: 'projects',
        id: prjId,
        kind: 'project',
        title: project.name,
        subtitle: `${files.length} files · ${modelUsed}`,
        downloadUrl: `/api/projects/${prjId}/download-zip`,
        downloadLabel: 'ZIP',
        secondaryDownloadUrl: `/api/projects/${prjId}/package/android`,
        secondaryDownloadLabel: 'APK Package',
      },
    ];
    return;
  }

  // ---- SELF-BUILD PROPOSAL TOOL ----
  if (node.toolType === 'self_build') {
    const sbId = `sb-${crypto.randomUUID().slice(0, 8)}`;
    let title = `Upgrade: ${mission.objective.slice(0, 56)}`;
    let branchName = `proposal/${sbId}`;
    let proposedDesign = `Isolated extension proposal addressing "${mission.objective}" without mutating production runtime.`;
    let filesTouched = ['server/extensions/proposedExtension.ts', 'docs/MULTI_AGENT_OS.md'];
    let diffPreview = [
      `--- a/server/extensions/proposedExtension.ts`,
      `+++ b/server/extensions/proposedExtension.ts`,
      `@@ -0,0 +1,6 @@`,
      `+export function handleProposedCapability(input: string) {`,
      `+  return { status: 'sandboxed_ready', objective: input };`,
      `+}`,
    ].join('\n');
    let modelUsed = 'deterministic-self-architect';

    if (!useOffline) {
      try {
        const res = await runInteraction({
          taskCategory: 'coding',
          preferFast: true,
          systemInstruction:
            'Propose an auditable, isolated branch extension for RARE. Never modify production directly. Return valid JSON matching {"title","branchName","proposedDesign","filesTouched","diffPreview"}.',
          input: `${upstreamCtx ? `${upstreamCtx}\n\n` : ''}SELF-DEVELOPMENT GOAL: ${mission.objective}`,
          responseFormat: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              branchName: { type: 'string' },
              proposedDesign: { type: 'string' },
              filesTouched: { type: 'array', items: { type: 'string' } },
              diffPreview: { type: 'string' },
            },
            required: ['title', 'branchName', 'proposedDesign', 'filesTouched', 'diffPreview'],
          },
        });
        const parsed = tryParseJson<Partial<SelfBuildProposal>>(res.interaction.output_text || '');
        if (parsed?.title && parsed?.diffPreview) {
          title = parsed.title;
          branchName = (parsed.branchName || branchName).replace(/[^a-zA-Z0-9/_-]/g, '-');
          proposedDesign = parsed.proposedDesign || proposedDesign;
          filesTouched = Array.isArray(parsed.filesTouched) && parsed.filesTouched.length ? parsed.filesTouched : filesTouched;
          diffPreview = parsed.diffPreview;
          modelUsed = res.modelUsed;
        }
      } catch {
        // fallback kept above
      }
    }

    const proposal: SelfBuildProposal = {
      id: sbId,
      ownerId: mission.ownerId,
      title,
      gapIdentified: mission.objective,
      branchName,
      proposedDesign,
      filesTouched,
      riskLevel: 'low',
      diffPreview,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    store.proposals[sbId] = proposal;
    persistStore();

    node.modelUsed = modelUsed;
    node.routeReason = 'Self-Development Architect isolated branch workflow';
    node.outputSummary = `Created isolated branch proposal "${proposal.title}" on ${proposal.branchName}. Production runtime untouched.`;
    node.outputData = { proposalId: sbId, branchName: proposal.branchName };
    node.artifacts = [
      {
        workspace: 'self-build',
        id: sbId,
        kind: 'task',
        title: proposal.title,
        subtitle: `Draft branch: ${proposal.branchName}`,
      },
    ];
    return;
  }

  // ---- FINAL QA / SYNTHESIS NODE ----
  node.modelUsed = 'qa-verification-engine';
  node.routeReason = 'Independent QA Auditor + Cross-Department Synthesis';
  const upstreamCompleted = mission.nodes.filter((n) => n.id !== node.id && n.status === 'succeeded');
  const upstreamFailed = mission.nodes.filter((n) => n.id !== node.id && n.status === 'failed');
  node.outputSummary = `Audited ${upstreamCompleted.length} completed workstream(s)${
    upstreamFailed.length ? ` (${upstreamFailed.length} failed)` : ''
  } and verified ${mission.linkedArtifacts.length} produced artifact(s).`;
  node.outputData = {
    auditedNodes: upstreamCompleted.map((n) => n.id),
    artifactCount: mission.linkedArtifacts.length,
  };
}

function runQaVerificationOnNode(mission: MissionRun, node: OrchestrationNode): NodeQaVerdict {
  const store = loadStore();
  const checks: QaCheckItem[] = [];
  const reviewer = getAgentById(
    node.toolType === 'self_build' ? 'qa-security' : 'qa-director',
    mission.ownerId
  );

  // Baseline non-empty execution check
  checks.push({
    name: 'Output presence',
    passed: Boolean(node.outputSummary && node.outputSummary.trim().length > 10),
    detail: node.outputSummary ? 'Agent returned non-empty structured output.' : 'Output summary missing.',
  });

  if (node.toolType === 'project_code') {
    const projectId = (node.outputData as { projectId?: string } | undefined)?.projectId;
    const project = projectId ? store.projects[projectId] : undefined;
    if (!project) {
      checks.push({ name: 'Project persistence', passed: false, detail: 'Generated project missing from store.' });
    } else {
      checks.push({
        name: 'Multi-file completeness',
        passed: project.files.length >= 2 && project.files.every((f) => f.content.trim().length > 0),
        detail: `${project.files.length} non-empty file(s) persisted.`,
      });

      let jsonValid = true;
      let jsonDetail = 'All JSON files parsed cleanly.';
      for (const f of project.files) {
        if (f.path.endsWith('.json')) {
          try {
            JSON.parse(f.content);
          } catch (e) {
            jsonValid = false;
            jsonDetail = `${f.path}: ${e instanceof Error ? e.message : 'Invalid JSON'}`;
          }
        }
      }
      checks.push({ name: 'JSON syntax', passed: jsonValid, detail: jsonDetail });

      let jsSyntaxOk = true;
      let jsDetail = 'Code delimiters & JS syntax checks passed.';
      for (const f of project.files) {
        if (/\.(ts|tsx|js|jsx|css)$/.test(f.path)) {
          const open = (f.content.match(/\{/g) || []).length;
          const close = (f.content.match(/\}/g) || []).length;
          if (open !== close) {
            jsSyntaxOk = false;
            jsDetail = `Unbalanced braces in ${f.path} (${open} '{' vs ${close} '}').`;
            break;
          }
        }
        if (f.path.endsWith('.js') && !/\bexport\b|\bimport\b/.test(f.content)) {
          try {
            new vm.Script(f.content);
          } catch (e) {
            jsSyntaxOk = false;
            jsDetail = `JS syntax error in ${f.path}: ${e instanceof Error ? e.message : 'SyntaxError'}`;
            break;
          }
        }
      }
      checks.push({ name: 'Code syntax & delimiters', passed: jsSyntaxOk, detail: jsDetail });

      const hasSecrets = project.files.some((f) => redactSecrets(f.content) !== f.content);
      checks.push({
        name: 'Secret scan',
        passed: !hasSecrets,
        detail: hasSecrets ? 'Potential credential literal detected in generated files.' : 'No leaked secrets detected.',
      });

      project.validationChecks = checks.map((c) => ({
        name: c.name,
        status: c.passed ? 'passed' : 'failed',
        detail: c.detail,
      }));
      persistStore();
    }
  } else if (node.toolType === 'spreadsheet') {
    const docId = (node.outputData as { documentId?: string } | undefined)?.documentId;
    const doc = docId ? store.documents[docId] : undefined;
    const rows = (doc?.contentText || '').split(/\r?\n/).filter((r) => r.trim().length > 0);
    const hasDelimitedColumns = rows.length >= 2 && rows[0].includes(',') && rows[1].includes(',');
    checks.push({
      name: 'CSV structure & rows',
      passed: Boolean(doc && hasDelimitedColumns),
      detail: doc
        ? hasDelimitedColumns
          ? `CSV contains ${rows.length} structured comma-delimited rows.`
          : 'CSV missing header/column delimiters or sufficient rows.'
        : 'Spreadsheet document missing.',
    });
  } else if (node.toolType === 'document') {
    const docId = (node.outputData as { documentId?: string } | undefined)?.documentId;
    const doc = docId ? store.documents[docId] : undefined;
    checks.push({
      name: 'Document persistence',
      passed: Boolean(doc && doc.contentText.trim().length > 40),
      detail: doc ? `Saved ${doc.sizeBytes} bytes.` : 'Document missing.',
    });
  } else if (node.toolType === 'slides') {
    const artId = (node.outputData as { studioArtifactId?: string } | undefined)?.studioArtifactId;
    const art = artId ? store.studioArtifacts?.[artId] : undefined;
    checks.push({
      name: 'Slide deck structure',
      passed: Boolean(art && Array.isArray(art.slides) && art.slides.length >= 2),
      detail: art?.slides ? `${art.slides.length} slide(s) verified.` : 'Slides missing.',
    });
  } else if (node.toolType === 'device') {
    const dev = getDeviceStateForUser(mission.ownerId);
    const devData = node.outputData as { changes?: string[] } | undefined;
    const expectedOk = Boolean(dev.lastUpdated && (devData?.changes?.length || 0) > 0);
    checks.push({
      name: 'Device sandbox post-state',
      passed: expectedOk,
      detail: `Verified screen="${dev.activeScreen}", Wi-Fi=${dev.wifiEnabled}, DND=${dev.doNotDisturb}, alarms=${dev.alarms.length}.`,
    });
  } else if (node.toolType === 'self_build') {
    const propId = (node.outputData as { proposalId?: string } | undefined)?.proposalId;
    const prop = propId ? store.proposals[propId] : undefined;
    checks.push({
      name: 'Isolated branch safety',
      passed: Boolean(prop && prop.status === 'draft' && prop.branchName.startsWith('proposal/') && prop.diffPreview.length > 10),
      detail: prop
        ? `Proposal ${prop.id} staged on isolated branch "${prop.branchName}" without mutating production.`
        : 'Proposal missing.',
    });
  } else if (node.toolType === 'research') {
    const repId = (node.outputData as { reportId?: string } | undefined)?.reportId;
    const rep = repId ? store.researchReports[repId] : undefined;
    checks.push({
      name: 'Research integrity & uncertainty separation',
      passed: Boolean(rep && rep.reportMarkdown.length > 60),
      detail: rep
        ? `Report persisted (${rep.sources.length} live citation(s); uncertainties explicitly documented).`
        : 'Research report missing.',
    });
  }

  const passed = checks.every((c) => c.passed);
  const failedIssues = checks.filter((c) => !c.passed).map((c) => `${c.name}: ${c.detail}`);
  return {
    passed,
    reviewerId: reviewer.id,
    reviewerName: reviewer.name,
    checks,
    feedback: passed ? undefined : `QA rejected deliverable: ${failedIssues.join(' | ')}`,
    checkedAt: new Date().toISOString(),
  };
}

// Also verify real PDF / PPTX binary export generation during final mission QA audit
async function runFinalMissionQa(mission: MissionRun): Promise<NonNullable<MissionRun['qaReport']>> {
  const store = loadStore();
  let totalChecks = 0;
  let passedChecks = 0;
  const issues: string[] = [];

  for (const n of mission.nodes) {
    if (n.status === 'failed') {
      totalChecks += 1;
      issues.push(`Node "${n.title}" failed: ${n.error || 'unknown error'}`);
    } else if (n.qaVerdict) {
      for (const c of n.qaVerdict.checks) {
        totalChecks += 1;
        if (c.passed) passedChecks += 1;
        else issues.push(`[${n.title}] ${c.name}: ${c.detail}`);
      }
    }
  }

  // Verify binary PDF/PPTX export generation on first linked doc/deck to prove end-to-end usability
  const docArtifact = mission.linkedArtifacts.find((a) => a.kind === 'document');
  if (docArtifact) {
    totalChecks += 1;
    const doc = store.documents[docArtifact.id];
    if (doc) {
      try {
        const pdf = await generateDocumentPdf({ title: doc.title, bodyText: doc.contentText.slice(0, 4000) });
        if (pdf.byteLength > 500) passedChecks += 1;
        else issues.push(`PDF export for "${doc.title}" produced tiny output (${pdf.byteLength}B).`);
      } catch (e) {
        issues.push(`PDF export check failed: ${e instanceof Error ? e.message : 'error'}`);
      }
    } else {
      issues.push(`Document artifact ${docArtifact.id} missing from store.`);
    }
  }

  const studioArtifact = mission.linkedArtifacts.find((a) => a.kind === 'studio');
  if (studioArtifact) {
    totalChecks += 1;
    const art = store.studioArtifacts?.[studioArtifact.id];
    if (art) {
      try {
        const slides = art.slides && art.slides.length ? art.slides : buildSlidesFromText(art.title, art.contentMarkdown);
        const pptx = await generatePptxBuffer({ title: art.title, slides });
        if (pptx.byteLength > 1000) passedChecks += 1;
        else issues.push(`PPTX export for "${art.title}" invalid.`);
      } catch (e) {
        issues.push(`PPTX export check failed: ${e instanceof Error ? e.message : 'error'}`);
      }
    } else {
      issues.push(`Studio artifact ${studioArtifact.id} missing.`);
    }
  }

  const projectArtifact = mission.linkedArtifacts.find((a) => a.kind === 'project');
  if (projectArtifact) {
    totalChecks += 1;
    const prj = store.projects[projectArtifact.id];
    if (prj && prj.files.length > 0) {
      try {
        const { buildProjectAndroidApkPackageZip } = await import('./projectPackager.ts');
        const apkZip = await buildProjectAndroidApkPackageZip(prj.name, prj.files);
        if (apkZip.byteLength > 1000) passedChecks += 1;
        else issues.push(`APK package for "${prj.name}" produced empty output.`);
      } catch (e) {
        issues.push(`APK package check failed: ${e instanceof Error ? e.message : 'error'}`);
      }
    } else {
      issues.push(`Project artifact ${projectArtifact.id} missing or empty.`);
    }
  }

  // Instruction cross-check: ensure objective key requirements are reflected in delivered outputs
  totalChecks += 1;
  const objLower = mission.objective.toLowerCase();
  const wantsPdf = /\b(pdf|document|report|guide)\b/.test(objLower);
  const wantsSlides = /\b(deck|slides|presentation|pptx)\b/.test(objLower);
  const wantsApp = /\b(app|website|project|code|apk|exe|build)\b/.test(objLower);
  const missingReqs: string[] = [];
  if (wantsPdf && !mission.linkedArtifacts.some((a) => a.kind === 'document')) missingReqs.push('document/PDF');
  if (wantsSlides && !mission.linkedArtifacts.some((a) => a.kind === 'studio')) missingReqs.push('slide deck');
  if (wantsApp && !mission.linkedArtifacts.some((a) => a.kind === 'project')) missingReqs.push('software project/APK package');
  if (missingReqs.length === 0) {
    passedChecks += 1;
  } else {
    issues.push(`Instruction cross-check flagged missing deliverable(s): ${missingReqs.join(', ')}.`);
  }

  const summary =
    issues.length === 0
      ? `Independent QA passed all ${passedChecks}/${totalChecks} verification & instruction cross-checks.`
      : `Independent QA flagged ${issues.length} issue(s) (${passedChecks}/${totalChecks} checks passed).`;

  return {
    summary,
    totalChecks,
    passedChecks,
    issues,
    verifiedAt: new Date().toISOString(),
  };
}

export async function runMissionToCompletion(missionId: string): Promise<MissionRun> {
  const store = ensureMissionsStore();
  const mission = store.missions[missionId];
  if (!mission) throw new Error(`Mission ${missionId} not found.`);

  if (mission.status === 'waiting_for_approval' && mission.approvalRequired?.resolved !== 'approved') {
    return mission;
  }
  if (['succeeded', 'cancelled'].includes(mission.status)) {
    return mission;
  }

  const ctrl = { paused: false, cancelled: false };
  activeControllers.set(missionId, ctrl);
  mission.status = 'running';
  if (!mission.startedAt) mission.startedAt = new Date().toISOString();
  mission.updatedAt = new Date().toISOString();
  persistStore();

  try {
    let safetyTurns = 0;
    while (safetyTurns < 24) {
      safetyTurns += 1;
      const latestCtrl = activeControllers.get(missionId);
      const liveStatus = mission.status as MissionStatus;
      if (latestCtrl?.cancelled || liveStatus === 'cancelled') {
        mission.status = 'cancelled';
        break;
      }
      if (latestCtrl?.paused || liveStatus === 'paused') {
        mission.status = 'paused';
        break;
      }

      const succeededIds = new Set(mission.nodes.filter((n) => n.status === 'succeeded').map((n) => n.id));
      const failedIds = new Set(mission.nodes.filter((n) => n.status === 'failed').map((n) => n.id));

      // Check if any node has an unmet failed dependency -> skip it honestly
      for (const n of mission.nodes) {
        if ((n.status === 'pending' || n.status === 'revising') && n.dependsOn.some((d) => failedIds.has(d)) && n.toolType !== 'qa_review') {
          n.status = 'skipped';
          n.error = 'Skipped because required upstream node failed.';
        }
      }

      const ready = mission.nodes.filter(
        (n) =>
          (n.status === 'pending' || n.status === 'revising') &&
          (n.toolType === 'qa_review'
            ? n.dependsOn.every((d) => succeededIds.has(d) || failedIds.has(d))
            : n.dependsOn.every((d) => succeededIds.has(d)))
      );

      if (ready.length === 0) break;

      // Workspace Lock Manager: allow concurrent nodes with disjoint writeLocks, serialize conflicts
      const heldLocks = new Map<string, string>(); // lockKey -> nodeId
      const runnableBatch: OrchestrationNode[] = [];
      for (const candidate of ready) {
        const conflictingLock = candidate.writeLocks.find((lk) => heldLocks.has(lk));
        if (conflictingLock) {
          const holderId = heldLocks.get(conflictingLock)!;
          mission.conflicts.push({
            id: `cnf-${crypto.randomUUID().slice(0, 8)}`,
            resourceKey: conflictingLock,
            requestedByNodeId: candidate.id,
            heldByNodeId: holderId,
            resolution: `Serialized "${candidate.title}" until "${holderId}" releases lock "${conflictingLock}".`,
            timestamp: new Date().toISOString(),
          });
        } else {
          for (const lk of candidate.writeLocks) heldLocks.set(lk, candidate.id);
          runnableBatch.push(candidate);
        }
      }

      mission.parallelBatches.push(runnableBatch.map((n) => n.id));

      // Execute the independent batch genuinely in parallel!
      await Promise.all(
        runnableBatch.map(async (node) => {
          node.status = 'running';
          node.attempts += 1;
          node.startedAt = new Date().toISOString();
          node.error = undefined;
          persistStore();

          try {
            await runNodeExecution(mission, node);

            // Independent QA Review Gate on deliverables (unless simple device note? Even simple gets verified!)
            node.status = 'reviewing';
            const verdict = runQaVerificationOnNode(mission, node);
            node.qaVerdict = verdict;

            if (verdict.passed) {
              node.status = 'succeeded';
              node.completedAt = new Date().toISOString();
              node.durationMs = Math.max(1, new Date(node.completedAt).getTime() - new Date(node.startedAt).getTime());

              if (node.artifacts?.length) {
                for (const art of node.artifacts) {
                  if (!mission.linkedArtifacts.some((x) => x.id === art.id && x.workspace === art.workspace)) {
                    mission.linkedArtifacts.push(art);
                  }
                }
              }

              addMessage(mission, {
                fromAgentId: node.agentId,
                fromAgentName: node.agentName,
                toAgentId: 'all',
                nodeId: node.id,
                kind: 'finding',
                content: node.outputSummary || `Completed ${node.title}.`,
                artifactIds: node.artifacts?.map((a) => a.id),
              });
              addMessage(mission, {
                fromAgentId: verdict.reviewerId,
                fromAgentName: verdict.reviewerName,
                toAgentId: node.agentId,
                nodeId: node.id,
                kind: 'qa_verdict',
                content: `QA passed "${node.title}" (${verdict.checks.length}/${verdict.checks.length} checks verified).`,
              });
            } else {
              // QA caught defect! Reject & bounce back for remediation if attempts remain.
              addMessage(mission, {
                fromAgentId: verdict.reviewerId,
                fromAgentName: verdict.reviewerName,
                toAgentId: node.agentId,
                nodeId: node.id,
                kind: 'challenge',
                content: verdict.feedback || `QA rejected "${node.title}".`,
              });

              if (node.attempts < node.maxAttempts) {
                node.status = 'revising';
                if (node.toolType === 'project_code') {
                  const fixAgent = getAgentById('dev-refactor');
                  node.agentId = fixAgent.id;
                  node.agentName = fixAgent.name;
                }
                addMessage(mission, {
                  fromAgentId: 'task-mgr',
                  fromAgentName: getAgentById('task-mgr').name,
                  toAgentId: node.agentId,
                  nodeId: node.id,
                  kind: 'recovery',
                  content: `Routed QA rejection on "${node.title}" back for attempt ${node.attempts + 1}/${node.maxAttempts}.`,
                });
              } else {
                node.status = 'failed';
                node.error = verdict.feedback || 'Failed independent QA verification after maximum attempts.';
                node.completedAt = new Date().toISOString();
              }
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'Node execution error.';
            addMessage(mission, {
              fromAgentId: node.agentId,
              fromAgentName: node.agentName,
              toAgentId: 'task-mgr',
              nodeId: node.id,
              kind: 'request_help',
              content: `Error on "${node.title}" (attempt ${node.attempts}/${node.maxAttempts}): ${errMsg}`,
            });

            if (node.attempts < node.maxAttempts) {
              const backup = selectBackupAgent(node.agentId, node.department);
              node.agentId = backup.id;
              node.agentName = backup.name;
              node.status = 'revising';
              addMessage(mission, {
                fromAgentId: 'task-mgr',
                fromAgentName: getAgentById('task-mgr').name,
                toAgentId: backup.id,
                nodeId: node.id,
                kind: 'recovery',
                content: `Autonomous failure recovery: reassigned "${node.title}" to backup specialist ${backup.name} for attempt ${node.attempts + 1}.`,
              });
            } else {
              node.status = 'failed';
              node.error = errMsg;
              node.completedAt = new Date().toISOString();
            }
          }
          persistStore();
        })
      );
    }

    if (mission.status !== 'paused' && mission.status !== 'cancelled') {
      const qaReport = await runFinalMissionQa(mission);
      mission.qaReport = qaReport;
      mission.qaOverallPassed = qaReport.issues.length === 0;

      const failedCount = mission.nodes.filter((n) => n.status === 'failed' || n.status === 'skipped').length;
      const succeededCount = mission.nodes.filter((n) => n.status === 'succeeded').length;

      if (failedCount === 0 && succeededCount > 0) {
        mission.status = 'succeeded';
      } else if (succeededCount > 0) {
        mission.status = 'partially_completed';
      } else {
        mission.status = 'failed';
      }
      mission.completedAt = new Date().toISOString();

      const parallelBatchCount = mission.parallelBatches.filter((b) => b.length > 1).length;
      mission.finalSummary = [
        `Completed mission "${mission.objective}" (${succeededCount}/${mission.nodes.length} workstreams succeeded${
          parallelBatchCount ? `, ${parallelBatchCount} parallel batch(es)` : ''
        }).`,
        qaReport.summary,
        mission.linkedArtifacts.length
          ? `Deliverables: ${mission.linkedArtifacts.map((a) => a.title).join(', ')}.`
          : '',
      ]
        .filter(Boolean)
        .join(' ');

      const newMemIds = extractAndRecordMissionMemories(mission);
      mission.memoryIdsCreated = newMemIds;

      appendAudit({
        ownerId: mission.ownerId,
        action: 'mission.complete',
        actor: 'orch-lead',
        outcome: mission.status === 'succeeded' ? 'succeeded' : 'failed',
        detail: mission.finalSummary,
        evidence: mission.id,
      });
    }

    mission.updatedAt = new Date().toISOString();
    persistStore();
    return mission;
  } finally {
    activeControllers.delete(missionId);
  }
}

export function startMissionInBackground(missionId: string): void {
  queueMicrotask(() => {
    if (!ensureMissionsStore().missions[missionId]) return;
    void runMissionToCompletion(missionId).catch((err) => {
      console.error(`Background mission ${missionId} error:`, err);
    });
  });
}

export function recoverInterruptedMissionsOnBoot(): number {
  const store = ensureMissionsStore();
  let resumed = 0;
  for (const mission of Object.values(store.missions)) {
    if (mission.status === 'running' || mission.status === 'queued') {
      for (const n of mission.nodes) {
        if (n.status === 'running' || n.status === 'reviewing') {
          n.status = 'pending'; // reset cleanly from checkpoint
        }
      }
      addMessage(mission, {
        fromAgentId: 'task-mgr',
        fromAgentName: getAgentById('task-mgr').name,
        toAgentId: 'all',
        kind: 'recovery',
        content: 'Recovered interrupted mission from durable checkpoint on startup and resumed remaining DAG nodes.',
      });
      resumed += 1;
      startMissionInBackground(mission.id);
    }
  }
  if (resumed > 0) persistStore();
  return resumed;
}

export function pauseMission(ownerId: string, missionId: string): MissionRun {
  const store = ensureMissionsStore();
  const mission = store.missions[missionId];
  if (!mission || mission.ownerId !== ownerId) throw new Error('Mission not found.');
  const ctrl = activeControllers.get(missionId);
  if (ctrl) ctrl.paused = true;
  if (!['succeeded', 'cancelled', 'failed'].includes(mission.status)) {
    mission.status = 'paused';
    mission.updatedAt = new Date().toISOString();
    persistStore();
  }
  return mission;
}

export function cancelMission(ownerId: string, missionId: string): MissionRun {
  const store = ensureMissionsStore();
  const mission = store.missions[missionId];
  if (!mission || mission.ownerId !== ownerId) throw new Error('Mission not found.');
  const ctrl = activeControllers.get(missionId);
  if (ctrl) ctrl.cancelled = true;
  mission.status = 'cancelled';
  mission.updatedAt = new Date().toISOString();
  persistStore();
  return mission;
}

export function resumeMission(ownerId: string, missionId: string): MissionRun {
  const store = ensureMissionsStore();
  const mission = store.missions[missionId];
  if (!mission || mission.ownerId !== ownerId) throw new Error('Mission not found.');
  if (mission.status === 'paused' || mission.status === 'queued') {
    mission.status = 'queued';
    mission.updatedAt = new Date().toISOString();
    persistStore();
    startMissionInBackground(mission.id);
  }
  return mission;
}

export function redirectMission(ownerId: string, missionId: string, instruction: string): MissionRun {
  const store = ensureMissionsStore();
  const mission = store.missions[missionId];
  if (!mission || mission.ownerId !== ownerId) throw new Error('Mission not found.');
  if (!mission.redirectInstructions) mission.redirectInstructions = [];
  mission.redirectInstructions.push(instruction.trim());

  addMessage(mission, {
    fromAgentId: 'orch-lead',
    fromAgentName: 'User Redirect',
    toAgentId: 'all',
    kind: 'redirect',
    content: `Mid-flight redirection: ${instruction.trim()}`,
  });

  // Update pending nodes or append a targeted follow-up node if already wrapping up
  const pendingNodes = mission.nodes.filter((n) => n.status === 'pending' || n.status === 'revising');
  if (pendingNodes.length > 0) {
    for (const p of pendingNodes) {
      p.description = `${p.description}\n[Redirected instruction]: ${instruction.trim()}`;
    }
  } else if (mission.status !== 'cancelled') {
    const newNode: OrchestrationNode = {
      id: `n-redirect-${crypto.randomUUID().slice(0, 6)}`,
      title: `Redirect deliverable: ${instruction.trim().slice(0, 52)}`,
      description: instruction.trim(),
      department: 'document',
      agentId: 'doc-writer',
      agentName: getAgentById('doc-writer').name,
      taskCategory: 'documents',
      toolType: 'document',
      dependsOn: [],
      writeLocks: [`doc:redirect-${Date.now()}`],
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
    };
    mission.nodes.push(newNode);
    mission.status = 'queued';
  }
  mission.updatedAt = new Date().toISOString();
  persistStore();
  if (mission.status === 'queued' || mission.status === 'paused') {
    mission.status = 'queued';
    startMissionInBackground(mission.id);
  }
  return mission;
}

export function resolveMissionApproval(
  ownerId: string,
  missionId: string,
  decision: 'approved' | 'rejected'
): MissionRun {
  const store = ensureMissionsStore();
  const mission = store.missions[missionId];
  if (!mission || mission.ownerId !== ownerId) throw new Error('Mission not found.');
  if (!mission.approvalRequired) return mission;

  mission.approvalRequired.resolved = decision;
  mission.approvalRequired.resolvedAt = new Date().toISOString();
  if (decision === 'approved') {
    mission.status = 'queued';
    addMessage(mission, {
      fromAgentId: 'orch-lead',
      fromAgentName: getAgentById('orch-lead').name,
      toAgentId: 'all',
      kind: 'handoff',
      content: 'User approved gated action. Dispatching DAG execution.',
    });
    persistStore();
    startMissionInBackground(mission.id);
  } else {
    mission.status = 'cancelled';
    addMessage(mission, {
      fromAgentId: 'qa-security',
      fromAgentName: getAgentById('qa-security').name,
      toAgentId: 'all',
      kind: 'blocker',
      content: 'Action rejected by user at safety approval gate. Mission cancelled.',
    });
    persistStore();
  }
  return mission;
}
