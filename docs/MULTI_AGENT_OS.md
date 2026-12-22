# RARE Autonomous Operating System & Multi-Agent Architecture

## Core Principle
**The user defines WHAT needs to be accomplished; RARE determines HOW to accomplish it.**

Rather than acting as a single stateless chatbot, RARE operates a persistent, dependency-aware multi-agent execution engine across all workspace departments.

---

## 1. Central Orchestration Engine (`server/autonomousOrchestrator.ts`)
1. **Intent & Complexity Classification**:
   - Simple single-step intents (e.g., device toggles, quick alarms, single notes) execute with a lean single-agent plan without unnecessary multi-agent overhead.
   - Multi-deliverable or cross-department goals automatically decompose into a directed acyclic graph (`OrchestrationNode[]`) with explicit `dependsOn` links and exclusive `writeLocks`.
2. **Genuine Parallel Execution & Workspace Mutexes**:
   - Each scheduling tick evaluates all nodes whose upstream `dependsOn` have succeeded.
   - Independent nodes with disjoint `writeLocks` execute concurrently in `Promise.all`, tracked via `parallelBatches`.
   - When ready nodes request overlapping `writeLocks`, the Lock Coordinator serializes the second node until the lock holder finishes and records the conflict resolution in `mission.conflicts`.
3. **Checkpointing & Background Recovery**:
   - Mission state persists atomically in `data/rare-store.json` after every node batch.
   - `recoverInterruptedMissionsOnBoot()` runs on server startup and automatically resumes interrupted `running` / `queued` missions from their saved checkpoint.
4. **Live Controls & Approval Gates**:
   - Users can `pause`, `resume`, `redirect` (inject new instructions mid-flight), or `cancel` missions live via `/api/missions/*` or inline in Chat.
   - Destructive, irreversible, or external credential-mutating objectives pause cleanly at a safety `waiting_for_approval` gate without slowing down normal local work.

---

## 2. Specialist Agent Workforce (`server/agentRegistry.ts`)
Specialist roles are organized across 7 departments plus runtime dynamic spawning (`spawnDynamicSpecialist`):
- **Management & Coordination**: Orchestrator Lead (`orch-lead`), Task Planner (`planner-arch`), Task Manager (`task-mgr`), Context & Memory Agent (`memory-archivist`), Quality Assurance Agent (`qa-director`).
- **Research**: Web Research Specialist (`res-web`), Document Analyst (`res-docs`), Synthesis Specialist (`res-synth`).
- **Development**: Software Architect (`dev-arch`), Backend Engineer (`dev-backend`), Frontend Engineer (`dev-frontend`), Code Review & Fix Engineer (`dev-refactor`).
- **Testing & Review**: Static & Structural Tester (`qa-tester`), Security & Isolation Reviewer (`qa-security`).
- **Document & Presentation**: Document Writer (`doc-writer`), Spreadsheet Analyst (`doc-sheet`), Presentation Designer (`doc-slides`).
- **Device Operations**: Device Specialist (`dev-sandbox`).
- **Self-Development**: Self-Development Architect (`self-arch`).

---

## 3. Inter-Agent Collaboration Bus
All agents communicate through structured `AgentMessage` events (`finding`, `handoff`, `request_help`, `challenge`, `blocker`, `qa_verdict`, `redirect`, `recovery`). Dependent downstream agents automatically receive upstream findings and artifact links in their execution context.

---

## 4. Shared Context & Long-Term Memory (`server/memoryEngine.ts`)
Six categorized, deduplicated memory namespaces stored strictly per `ownerId`:
- `user_memory` (preferences, identity, explicit styles)
- `project_memory` (stack constraints, architectural decisions)
- `task_memory` (active task parameters)
- `agent_working_memory` (intermediate working notes)
- `technical_knowledge` (researched technical findings)
- `execution_history` (outcomes, QA metrics, lessons learned)

Every entry carries `source` provenance, `confidence` (0.05–1.0), optional `uncertainty`, timestamps, and automatic pre-task keyword + category retrieval.

---

## 5. Free-Tier Model Gateway & Automatic Failover (`server/modelGateway.ts`)
- Dynamically selects healthy free models based on `taskCategory` (`coding`, `research`, `documents`, `slides`, `chat`, `transcribe`, `tts`, `live_voice`).
- Automatically tracks quota exhaustion cooldowns and circuit breakers, switching immediately to the next configured free model without failing mid-workflow or invoking paid APIs (`allowPaidFallback: false`).

---

## 6. Independent Quality Assurance Gate
No executing agent certifies its own output:
- **`project_code`**: checks multi-file completeness, `JSON.parse` validation, delimiter/brace balance, Node `vm.Script` JS syntax parsing, and secret-redaction checks. Defective deliverables fail QA and bounce back (`revising`) to `dev-refactor` for remediation.
- **`document` / `spreadsheet` / `slides`**: verifies content completeness, CSV structure/rows, and real binary PDF (`pdf-lib`) & PPTX (`pptxgenjs`) generation.
- **`device`**: re-reads `deviceStates` to confirm post-action state matches intended command and verifies Android intent URI creation.
- **`self_build`**: confirms isolated branch naming (`proposal/...`), diff preview presence, and `draft` review status without mutating production code.

---

## 7. Security, Isolation & Honest Platform Boundaries
- **Tenant Isolation**: Every mission, memory entry, task, document, project, report, plugin credential, and test run is strictly scoped to `req.auth.ownerId`.
- **Network & File Safety**: SSRF guard (`validateExternalUrl`) blocks private/loopback/cloud-metadata IPs; path traversal guard (`safeResolveInside`) confines binary storage; `redactSecrets` sanitizes logs and memories.
- **Honest Hardware Limits**: Physical Android OS hardware toggles (`AccessibilityService`) and native Android Gradle APK compilation are not available inside a Linux web container. Device operations run truthfully in the persistent Web Device Sandbox and emit standard Android `intent:#Intent;...` deep links for the companion client.
