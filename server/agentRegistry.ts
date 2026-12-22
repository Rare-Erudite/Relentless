import crypto from 'node:crypto';
import type { AgentDefinition, AgentDepartment, MissionComplexity } from '../src/types.ts';
import { loadStore, persistStore } from './store.ts';

export const CORE_AGENTS: AgentDefinition[] = [
  // Management & Coordination
  {
    id: 'orch-lead',
    name: 'Orchestrator Lead',
    role: 'Central Mission Director',
    department: 'management',
    description: 'Interprets user outcomes, decomposes dependency DAGs, allocates parallel batches, and governs final delivery.',
    capabilities: ['intent_analysis', 'dag_planning', 'team_composition', 'conflict_resolution'],
    preferredCategory: 'chat',
    writeScope: 'mission:control',
    canChallenge: true,
  },
  {
    id: 'planner-arch',
    name: 'Task Planner',
    role: 'Execution Strategist',
    department: 'management',
    description: 'Constructs sequenced and parallel subtask plans with resource lock boundaries and risk assessment.',
    capabilities: ['decomposition', 'dependency_mapping', 'milestone_design'],
    preferredCategory: 'coding',
    writeScope: 'mission:plan',
    canChallenge: true,
  },
  {
    id: 'task-mgr',
    name: 'Task Manager',
    role: 'Concurrency & Checkpoint Coordinator',
    department: 'management',
    description: 'Schedules ready DAG batches, enforces file/workspace mutex locks, and tracks durable checkpoints.',
    capabilities: ['batch_scheduling', 'lock_management', 'failure_recovery'],
    preferredCategory: 'chat',
    writeScope: 'mission:locks',
    canChallenge: false,
  },
  {
    id: 'memory-archivist',
    name: 'Context & Memory Agent',
    role: 'Knowledge & Provenance Archivist',
    department: 'management',
    description: 'Retrieves relevant historical memory before execution and curates deduplicated knowledge afterward.',
    capabilities: ['memory_retrieval', 'deduplication', 'provenance_tracking'],
    preferredCategory: 'documents',
    writeScope: 'memory:store',
    canChallenge: false,
  },
  {
    id: 'qa-director',
    name: 'Quality Assurance Agent',
    role: 'Independent Deliverable Reviewer',
    department: 'testing',
    description: 'Independently audits generated code, documents, slides, spreadsheets, research citations, and device state.',
    capabilities: ['artifact_verification', 'defect_detection', 'rejection_routing', 'compliance_audit'],
    preferredCategory: 'coding',
    writeScope: 'qa:verdicts',
    canChallenge: true,
  },

  // Research Department
  {
    id: 'res-web',
    name: 'Web Research Specialist',
    role: 'Grounded Information Investigator',
    department: 'research',
    description: 'Runs live grounded search queries, verifies sources, and separates confirmed facts from uncertainties.',
    capabilities: ['web_search', 'source_grounding', 'url_reading'],
    preferredCategory: 'research',
    writeScope: 'research:web',
    canChallenge: false,
  },
  {
    id: 'res-docs',
    name: 'Document Analyst',
    role: 'Source & Knowledge Extractor',
    department: 'research',
    description: 'Analyzes uploaded files, transcripts, and workspace artifacts to surface structured evidence.',
    capabilities: ['document_analysis', 'evidence_extraction', 'cross_referencing'],
    preferredCategory: 'documents',
    writeScope: 'research:docs',
    canChallenge: false,
  },
  {
    id: 'res-synth',
    name: 'Synthesis Specialist',
    role: 'Executive Synthesizer',
    department: 'research',
    description: 'Synthesizes findings across research, technical, and document teams into cohesive actionable briefs.',
    capabilities: ['multi_source_synthesis', 'executive_briefing', 'gap_identification'],
    preferredCategory: 'research',
    writeScope: 'research:synthesis',
    canChallenge: true,
  },

  // Development Department
  {
    id: 'dev-arch',
    name: 'Software Architect',
    role: 'System & Codebase Designer',
    department: 'development',
    description: 'Designs module boundaries, API contracts, schemas, and multi-file implementation architectures.',
    capabilities: ['system_design', 'api_design', 'architecture'],
    preferredCategory: 'coding',
    writeScope: 'project:architecture',
    canChallenge: true,
  },
  {
    id: 'dev-backend',
    name: 'Backend Engineer',
    role: 'Server & Runtime Builder',
    department: 'development',
    description: 'Implements Node.js/TypeScript APIs, schemas, validation, and complete software project modules.',
    capabilities: ['typescript', 'nodejs', 'api_implementation', 'data_modeling'],
    preferredCategory: 'coding',
    writeScope: 'project:backend',
    canChallenge: false,
  },
  {
    id: 'dev-frontend',
    name: 'Frontend Engineer',
    role: 'UI & Responsive Systems Builder',
    department: 'development',
    description: 'Crafts React/TypeScript interfaces, responsive layouts, and interactive components.',
    capabilities: ['react', 'tailwind', 'ui_engineering', 'accessibility'],
    preferredCategory: 'coding',
    writeScope: 'project:frontend',
    canChallenge: false,
  },
  {
    id: 'dev-refactor',
    name: 'Code Review & Fix Engineer',
    role: 'Remediation Specialist',
    department: 'development',
    description: 'Diagnoses build/syntax/QA rejections and patches affected files without breaking existing behavior.',
    capabilities: ['bug_fixing', 'refactoring', 'remediation'],
    preferredCategory: 'coding',
    writeScope: 'project:remediation',
    canChallenge: false,
  },

  // Testing & Review Department
  {
    id: 'qa-tester',
    name: 'Static & Structural Tester',
    role: 'Automated Validation Engineer',
    department: 'testing',
    description: 'Runs JSON syntax checks, delimiter/brace balance, script compilation checks, and completeness gates.',
    capabilities: ['syntax_validation', 'static_analysis', 'completeness_check'],
    preferredCategory: 'coding',
    writeScope: 'qa:static',
    canChallenge: true,
  },
  {
    id: 'qa-security',
    name: 'Security & Isolation Reviewer',
    role: 'AppSec Auditor',
    department: 'testing',
    description: 'Audits outputs for secret leakage, tenant isolation, SSRF guards, and safe code generation.',
    capabilities: ['security_audit', 'secret_scan', 'isolation_check'],
    preferredCategory: 'coding',
    writeScope: 'qa:security',
    canChallenge: true,
  },

  // Document & Media Department
  {
    id: 'doc-writer',
    name: 'Document Writer',
    role: 'Reports, Plans & PDF Specialist',
    department: 'document',
    description: 'Authors structured project reports, technical plans, and verified downloadable PDF documents.',
    capabilities: ['markdown_authoring', 'pdf_generation', 'technical_writing'],
    preferredCategory: 'documents',
    writeScope: 'doc:report',
    canChallenge: false,
  },
  {
    id: 'doc-sheet',
    name: 'Spreadsheet Analyst',
    role: 'Structured Data & CSV Specialist',
    department: 'document',
    description: 'Generates normalized CSV spreadsheets, comparison matrices, budgets, and KPI tables.',
    capabilities: ['csv_generation', 'data_modeling', 'metrics_tables'],
    preferredCategory: 'documents',
    writeScope: 'doc:spreadsheet',
    canChallenge: false,
  },
  {
    id: 'doc-slides',
    name: 'Presentation Designer',
    role: 'Slide Deck & PPTX Builder',
    department: 'document',
    description: 'Produces structured presentation outlines, speaker notes, and verified PPTX slide decks.',
    capabilities: ['slides_authoring', 'pptx_export', 'storytelling'],
    preferredCategory: 'slides',
    writeScope: 'studio:slides',
    canChallenge: false,
  },

  // Device Operations Department
  {
    id: 'dev-sandbox',
    name: 'Device Specialist',
    role: 'Closed-Loop Device Operator',
    department: 'device',
    description: 'Executes device setting changes, alarms, and notes inside the verified sandbox and generates Android intent deep links.',
    capabilities: ['device_controls', 'alarm_management', 'intent_links', 'closed_loop_verify'],
    preferredCategory: 'chat',
    writeScope: 'device:sandbox',
    canChallenge: false,
  },

  // Self-Development Department
  {
    id: 'self-arch',
    name: 'Self-Development Architect',
    role: 'Isolated Extension & Proposal Engineer',
    department: 'self_development',
    description: 'Diagnoses capability gaps in RARE and drafts isolated branch extension proposals with diffs and tests without touching production.',
    capabilities: ['gap_diagnosis', 'sandbox_proposals', 'diff_design'],
    preferredCategory: 'coding',
    writeScope: 'selfbuild:proposal',
    canChallenge: false,
  },
];

export function listAllAgents(ownerId?: string): AgentDefinition[] {
  const store = loadStore();
  const custom = ownerId ? store.customAgents?.[ownerId] || [] : [];
  return [...CORE_AGENTS, ...custom];
}

export function getAgentById(id: string, ownerId?: string): AgentDefinition {
  const found = listAllAgents(ownerId).find((a) => a.id === id);
  return found || CORE_AGENTS[0];
}

export function spawnDynamicSpecialist(params: {
  ownerId: string;
  name: string;
  role: string;
  department: AgentDepartment;
  description: string;
  capabilities: string[];
}): AgentDefinition {
  const store = loadStore();
  if (!store.customAgents) store.customAgents = {};
  if (!store.customAgents[params.ownerId]) store.customAgents[params.ownerId] = [];

  const existing = store.customAgents[params.ownerId].find(
    (a) => a.name.toLowerCase() === params.name.trim().toLowerCase()
  );
  if (existing) return existing;

  const agent: AgentDefinition = {
    id: `dyn-${crypto.randomUUID().slice(0, 8)}`,
    name: params.name.trim(),
    role: params.role.trim(),
    department: params.department,
    description: params.description.trim(),
    capabilities: params.capabilities,
    preferredCategory:
      params.department === 'research'
        ? 'research'
        : params.department === 'document'
          ? 'documents'
          : 'coding',
    writeScope: `dynamic:${params.department}`,
    canChallenge: params.department === 'testing' || params.department === 'management',
    isDynamic: true,
  };
  store.customAgents[params.ownerId].push(agent);
  persistStore();
  return agent;
}

export function detectSpecializedDomainAgent(objective: string, ownerId: string): AgentDefinition | null {
  const domainPatterns: Array<{
    regex: RegExp;
    name: string;
    role: string;
    department: AgentDepartment;
    capabilities: string[];
  }> = [
    {
      regex: /\b(financial|budget|revenue|pricing|roi|cashflow|forecast)\b/i,
      name: 'Financial Model Specialist',
      role: 'Quantitative Finance Analyst',
      department: 'document',
      capabilities: ['financial_modeling', 'csv_tables', 'sensitivity_analysis'],
    },
    {
      regex: /\b(compliance|gdpr|hipaa|policy|legal|contract|privacy)\b/i,
      name: 'Compliance Specialist',
      role: 'Risk & Policy Auditor',
      department: 'testing',
      capabilities: ['policy_audit', 'compliance_mapping', 'risk_assessment'],
    },
    {
      regex: /\b(marketing|go-to-market|gtm|launch\s+strategy|campaign|positioning)\b/i,
      name: 'GTM Strategy Specialist',
      role: 'Launch & Positioning Strategist',
      department: 'research',
      capabilities: ['market_positioning', 'launch_planning', 'audience_analysis'],
    },
  ];

  for (const pat of domainPatterns) {
    if (pat.regex.test(objective)) {
      return spawnDynamicSpecialist({
        ownerId,
        name: pat.name,
        role: pat.role,
        department: pat.department,
        description: `Dynamically spawned domain specialist for: ${objective.slice(0, 80)}`,
        capabilities: pat.capabilities,
      });
    }
  }
  return null;
}

export function selectBackupAgent(failedAgentId: string, department: AgentDepartment): AgentDefinition {
  const candidates = CORE_AGENTS.filter((a) => a.department === department && a.id !== failedAgentId);
  if (candidates.length > 0) return candidates[0];
  return CORE_AGENTS.find((a) => a.id === 'dev-refactor') || CORE_AGENTS[0];
}

export function summarizeTeamComposition(
  complexity: MissionComplexity,
  agentIds: string[],
  dynamicAgents: AgentDefinition[]
): string {
  const names = Array.from(new Set(agentIds)).map((id) => getAgentById(id).name);
  if (complexity === 'simple') {
    return `Lean execution: assigned ${names[0] || 'Specialist Agent'} directly without unnecessary orchestration overhead.`;
  }
  return `Coordinated ${names.length}-agent ${complexity.replace('_', ' ')} team (${names.join(', ')})${
    dynamicAgents.length ? ` + ${dynamicAgents.length} dynamically spawned domain specialist(s)` : ''
  }.`;
}
