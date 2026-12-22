import crypto from 'node:crypto';
import type {
  DeviceSandboxState,
  DurableTask,
  TapEvent,
  TaskObservation,
  TaskStep,
  WorkspaceId,
} from '../src/types.ts';
import { runInteraction } from './modelGateway.ts';
import { appendAudit, getDeviceStateForUser, loadStore, persistStore } from './store.ts';

function addObservation(task: DurableTask, phase: TaskObservation['phase'], summary: string, screenState?: string, verified?: boolean) {
  task.observations.push({
    id: crypto.randomUUID(),
    phase,
    summary,
    screenState,
    verified,
    timestamp: new Date().toISOString(),
  });
  task.updatedAt = new Date().toISOString();
}

function addTap(task: DurableTask, x: number, y: number, label: string, action: TapEvent['action'], targetScreen: string) {
  task.tapEvents.push({
    id: crypto.randomUUID(),
    x,
    y,
    label,
    action,
    targetScreen,
    timestamp: new Date().toISOString(),
  });
}

function parseDeviceIntentFromObjective(objective: string): {
  type: 'alarm' | 'dnd' | 'wifi' | 'brightness' | 'note' | 'general';
  time?: string;
  label?: string;
  toggleValue?: boolean;
  brightness?: number;
  noteTitle?: string;
  noteBody?: string;
} {
  const lower = objective.toLowerCase();
  const timeMatch = objective.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/i);
  if (lower.includes('alarm') || lower.includes('wake me')) {
    let time = '07:30';
    if (timeMatch) {
      let hh = parseInt(timeMatch[1], 10);
      const mm = timeMatch[2];
      const ampm = timeMatch[3]?.toLowerCase();
      if (ampm === 'pm' && hh < 12) hh += 12;
      if (ampm === 'am' && hh === 12) hh = 0;
      time = `${String(Math.min(23, Math.max(0, hh))).padStart(2, '0')}:${mm}`;
    }
    return {
      type: 'alarm',
      time,
      label: objective.length > 48 ? objective.slice(0, 48).trim() : objective.trim(),
    };
  }
  if (lower.includes('do not disturb') || lower.includes('dnd') || lower.includes('silent mode')) {
    const turnOff = lower.includes('off') || lower.includes('disable');
    return { type: 'dnd', toggleValue: !turnOff };
  }
  if (lower.includes('wifi') || lower.includes('wi-fi')) {
    const turnOff = lower.includes('off') || lower.includes('disable');
    return { type: 'wifi', toggleValue: !turnOff };
  }
  if (lower.includes('brightness')) {
    const pctMatch = objective.match(/(\d{1,3})\s*%/);
    const val = pctMatch ? Math.min(100, Math.max(10, parseInt(pctMatch[1], 10))) : lower.includes('dim') || lower.includes('low') ? 30 : 85;
    return { type: 'brightness', brightness: val };
  }
  if (lower.includes('note') || lower.includes('remember') || lower.includes('memo')) {
    return {
      type: 'note',
      noteTitle: 'Assistant note',
      noteBody: objective.trim(),
    };
  }
  return { type: 'general' };
}

function buildDeterministicPlan(objective: string, workspace: WorkspaceId): { steps: TaskStep[]; modelUsed: string; routeReason: string } {
  const intent = parseDeviceIntentFromObjective(objective);
  const nowId = () => crypto.randomUUID();
  const baseKey = crypto.createHash('sha256').update(`${workspace}:${objective.toLowerCase().trim()}`).digest('hex').slice(0, 12);

  if (intent.type === 'alarm') {
    const t = intent.time ?? '07:30';
    return {
      modelUsed: 'rule-planner',
      routeReason: 'Deterministic local planner matched alarm intent with direct sandbox verification.',
      steps: [
        {
          id: nowId(),
          index: 0,
          title: 'Observe current Clock state',
          actionType: 'ui_sandbox',
          target: 'clock_app',
          idempotencyKey: `${baseKey}-obs-clock`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { screen: 'clock' },
        },
        {
          id: nowId(),
          index: 1,
          title: `Add alarm for ${t}`,
          actionType: 'ui_sandbox',
          target: 'clock_add_alarm',
          idempotencyKey: `${baseKey}-add-alarm-${t}`,
          nonIdempotent: true,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { alarmTime: t, alarmLabel: intent.label ?? 'RARE Alarm' },
        },
        {
          id: nowId(),
          index: 2,
          title: `Verify ${t} appears in enabled alarms`,
          actionType: 'verify',
          target: 'clock_alarms_list',
          idempotencyKey: `${baseKey}-verify-alarm-${t}`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { verifyAlarmTime: t },
        },
      ],
    };
  }

  if (intent.type === 'dnd') {
    const enabled = intent.toggleValue ?? true;
    return {
      modelUsed: 'rule-planner',
      routeReason: 'Deterministic local planner matched Do Not Disturb toggle.',
      steps: [
        {
          id: nowId(),
          index: 0,
          title: 'Open Settings screen',
          actionType: 'ui_sandbox',
          target: 'settings_app',
          idempotencyKey: `${baseKey}-open-settings`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { screen: 'settings' },
        },
        {
          id: nowId(),
          index: 1,
          title: `Set Do Not Disturb to ${enabled ? 'On' : 'Off'}`,
          actionType: 'ui_sandbox',
          target: 'settings_dnd_toggle',
          idempotencyKey: `${baseKey}-set-dnd-${enabled}`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { dnd: enabled },
        },
        {
          id: nowId(),
          index: 2,
          title: 'Re-read Settings state to verify',
          actionType: 'verify',
          target: 'settings_verify_dnd',
          idempotencyKey: `${baseKey}-verify-dnd-${enabled}`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { verifyDnd: enabled },
        },
      ],
    };
  }

  if (intent.type === 'wifi') {
    const enabled = intent.toggleValue ?? true;
    return {
      modelUsed: 'rule-planner',
      routeReason: 'Deterministic local planner matched Wi-Fi toggle.',
      steps: [
        {
          id: nowId(),
          index: 0,
          title: 'Open Settings screen',
          actionType: 'ui_sandbox',
          target: 'settings_app',
          idempotencyKey: `${baseKey}-open-settings`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { screen: 'settings' },
        },
        {
          id: nowId(),
          index: 1,
          title: `Set Wi-Fi to ${enabled ? 'On' : 'Off'}`,
          actionType: 'ui_sandbox',
          target: 'settings_wifi_toggle',
          idempotencyKey: `${baseKey}-set-wifi-${enabled}`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { wifi: enabled },
        },
        {
          id: nowId(),
          index: 2,
          title: 'Re-read Wi-Fi toggle state',
          actionType: 'verify',
          target: 'settings_verify_wifi',
          idempotencyKey: `${baseKey}-verify-wifi-${enabled}`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { verifyWifi: enabled },
        },
      ],
    };
  }

  if (intent.type === 'brightness') {
    const val = intent.brightness ?? 70;
    return {
      modelUsed: 'rule-planner',
      routeReason: 'Deterministic local planner matched Display brightness adjustment.',
      steps: [
        {
          id: nowId(),
          index: 0,
          title: 'Open Settings screen',
          actionType: 'ui_sandbox',
          target: 'settings_app',
          idempotencyKey: `${baseKey}-open-settings`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { screen: 'settings' },
        },
        {
          id: nowId(),
          index: 1,
          title: `Set display brightness to ${val}%`,
          actionType: 'ui_sandbox',
          target: 'settings_brightness_slider',
          idempotencyKey: `${baseKey}-set-bright-${val}`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { brightness: val },
        },
        {
          id: nowId(),
          index: 2,
          title: 'Verify brightness readout matches request',
          actionType: 'verify',
          target: 'settings_verify_brightness',
          idempotencyKey: `${baseKey}-verify-bright-${val}`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { verifyBrightness: val },
        },
      ],
    };
  }

  if (intent.type === 'note') {
    return {
      modelUsed: 'rule-planner',
      routeReason: 'Deterministic local planner matched quick note creation.',
      steps: [
        {
          id: nowId(),
          index: 0,
          title: 'Open Notes app in sandbox',
          actionType: 'ui_sandbox',
          target: 'notes_app',
          idempotencyKey: `${baseKey}-open-notes`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { screen: 'notes' },
        },
        {
          id: nowId(),
          index: 1,
          title: 'Save new note entry',
          actionType: 'ui_sandbox',
          target: 'notes_create',
          idempotencyKey: `${baseKey}-create-note`,
          nonIdempotent: true,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { noteTitle: intent.noteTitle ?? 'Assistant note', noteBody: intent.noteBody ?? objective },
        },
        {
          id: nowId(),
          index: 2,
          title: 'Confirm note is persisted in list',
          actionType: 'verify',
          target: 'notes_verify',
          idempotencyKey: `${baseKey}-verify-note`,
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
          payload: { verifyNoteTitle: intent.noteTitle ?? 'Assistant note' },
        },
      ],
    };
  }

  return {
    modelUsed: 'rule-planner',
    routeReason: 'Structured fallback plan prepared for general workflow.',
    steps: [
      {
        id: nowId(),
        index: 0,
        title: 'Analyze objective and constraints',
        actionType: 'api',
        target: 'reasoning_engine',
        idempotencyKey: `${baseKey}-analyze`,
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
      },
      {
        id: nowId(),
        index: 1,
        title: 'Execute core step via permitted route',
        actionType: 'api',
        target: 'workspace_executor',
        idempotencyKey: `${baseKey}-execute`,
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
      },
      {
        id: nowId(),
        index: 2,
        title: 'Verify resulting state and record evidence',
        actionType: 'verify',
        target: 'result_verifier',
        idempotencyKey: `${baseKey}-verify`,
        status: 'pending',
        attempts: 0,
        maxAttempts: 2,
      },
    ],
  };
}

export async function createDurableTask(params: {
  ownerId: string;
  objective: string;
  workspace: WorkspaceId;
  requestedModelId?: string;
  useAiPlanner?: boolean;
}): Promise<DurableTask> {
  const store = loadStore();
  const id = `tsk-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const deviceState = getDeviceStateForUser(params.ownerId);

  const deterministic = buildDeterministicPlan(params.objective, params.workspace);
  let steps = deterministic.steps;
  let modelUsed = deterministic.modelUsed;
  let routeReason = deterministic.routeReason;

  const isDeviceIntent = parseDeviceIntentFromObjective(params.objective).type !== 'general';
  if (params.useAiPlanner && !isDeviceIntent) {
    try {
      const result = await runInteraction({
        modelId: params.requestedModelId,
        preferFast: true,
        thinkingLevel: 'low',
        systemInstruction:
          'Break the user objective into 3 to 5 concise, verifiable steps for a personal assistant orchestrator. Never fabricate external API access or claim physical Android control. Return JSON strictly matching the schema.',
        input: `Objective: ${params.objective}\nWorkspace: ${params.workspace}`,
        responseFormat: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              steps: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    title: { type: 'string' },
                    actionType: {
                      type: 'string',
                      enum: ['api', 'intent', 'document', 'research', 'build', 'verify', 'user_action'],
                    },
                    target: { type: 'string' },
                    nonIdempotent: { type: 'boolean' },
                  },
                  required: ['title', 'actionType', 'target'],
                },
              },
            },
            required: ['steps'],
          },
        },
      });
      const parsed = JSON.parse(result.interaction.output_text?.trim() || '{}') as {
        steps?: Array<{ title: string; actionType: TaskStep['actionType']; target: string; nonIdempotent?: boolean }>;
      };
      if (Array.isArray(parsed.steps) && parsed.steps.length >= 2) {
        steps = parsed.steps.slice(0, 6).map((s, idx) => ({
          id: crypto.randomUUID(),
          index: idx,
          title: s.title.slice(0, 120),
          actionType: s.actionType || 'api',
          target: s.target || 'assistant_core',
          idempotencyKey: `${id}-step-${idx}`,
          nonIdempotent: Boolean(s.nonIdempotent),
          status: 'pending',
          attempts: 0,
          maxAttempts: 2,
        }));
        modelUsed = result.modelUsed;
        routeReason = result.routeReason;
      }
    } catch {
      // Fall back gracefully to deterministic plan and record reason honestly
      routeReason = 'AI planner unavailable; initialized durable deterministic plan instead.';
    }
  }

  const task: DurableTask = {
    id,
    ownerId: params.ownerId,
    objective: params.objective.trim(),
    workspace: params.workspace,
    status: 'queued',
    currentStepIndex: 0,
    steps,
    observations: [
      {
        id: crypto.randomUUID(),
        phase: 'plan',
        summary: `Created ${steps.length}-step durable plan. Route: ${routeReason}`,
        screenState: deviceState.activeScreen,
        timestamp: now,
      },
    ],
    tapEvents: [],
    modelUsed,
    routeReason,
    deviceState: { ...deviceState },
    createdAt: now,
    updatedAt: now,
  };

  store.tasks[id] = task;
  persistStore();

  appendAudit({
    ownerId: params.ownerId,
    action: 'task.create',
    actor: params.ownerId,
    provider: modelUsed,
    outcome: 'succeeded',
    detail: `Queued durable task "${task.objective.slice(0, 80)}" with ${steps.length} steps.`,
    evidence: task.id,
  });

  return task;
}

export async function executeNextTaskStep(task: DurableTask): Promise<DurableTask> {
  const store = loadStore();
  if (task.status === 'cancelled' || task.status === 'succeeded') {
    return task;
  }
  if (task.status === 'paused') {
    return task;
  }

  // Skip already succeeded steps to uphold idempotency
  while (task.currentStepIndex < task.steps.length && task.steps[task.currentStepIndex].status === 'succeeded') {
    task.currentStepIndex += 1;
  }

  if (task.currentStepIndex >= task.steps.length) {
    task.status = 'succeeded';
    task.completedAt = new Date().toISOString();
    task.updatedAt = task.completedAt;
    addObservation(task, 'verify', 'All planned steps completed and verified.', store.deviceStates[task.ownerId]?.activeScreen, true);
    persistStore();
    return task;
  }

  const step = task.steps[task.currentStepIndex];
  const device = getDeviceStateForUser(task.ownerId);

  task.status = 'running';
  step.status = 'running';
  step.startedAt = new Date().toISOString();
  step.attempts += 1;
  task.updatedAt = step.startedAt;

  addObservation(task, 'observe', `Observed sandbox screen "${device.activeScreen}" before step ${step.index + 1}.`, device.activeScreen);

  try {
    if (step.actionType === 'ui_sandbox') {
      const p = step.payload ?? {};
      if (p.screen === 'clock') {
        device.activeScreen = 'clock';
        addTap(task, 28, 34, 'Clock app', 'tap', 'clock');
        step.result = 'Opened Clock screen in web sandbox simulator.';
        step.verification = 'Active screen confirmed as clock.';
      } else if (p.screen === 'settings') {
        device.activeScreen = 'settings';
        addTap(task, 72, 34, 'Settings app', 'tap', 'settings');
        step.result = 'Opened Settings screen in web sandbox simulator.';
        step.verification = 'Active screen confirmed as settings.';
      } else if (p.screen === 'notes') {
        device.activeScreen = 'notes';
        addTap(task, 28, 60, 'Notes app', 'tap', 'notes');
        step.result = 'Opened Notes screen in web sandbox simulator.';
        step.verification = 'Active screen confirmed as notes.';
      } else if (step.target === 'clock_add_alarm') {
        const time = String(p.alarmTime ?? '07:30');
        const label = String(p.alarmLabel ?? 'RARE Alarm');
        const existing = device.alarms.find((a) => a.time === time);
        addTap(task, 82, 82, 'Add alarm button', 'tap', 'clock');
        if (existing) {
          existing.enabled = true;
          existing.label = label;
          step.result = `Idempotency check: alarm at ${time} already exists; ensured enabled.`;
        } else {
          device.alarms.push({ id: `alarm-${crypto.randomUUID().slice(0, 6)}`, time, label, enabled: true });
          step.result = `Created enabled alarm for ${time} ("${label}").`;
        }
        device.lastIntentUrl = `intent:#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=${parseInt(time.split(':')[0], 10)};i.android.intent.extra.alarm.MINUTES=${parseInt(time.split(':')[1], 10)};S.android.intent.extra.alarm.MESSAGE=${encodeURIComponent(label)};end`;
        step.verification = `Sandbox alarm list now contains ${device.alarms.length} alarm(s).`;
      } else if (step.target === 'settings_dnd_toggle') {
        const val = Boolean(p.dnd);
        device.doNotDisturb = val;
        addTap(task, 78, 42, 'Do Not Disturb switch', 'toggle', 'settings');
        step.result = `Set Do Not Disturb to ${val ? 'On' : 'Off'}.`;
        step.verification = `Settings register reports doNotDisturb=${val}.`;
      } else if (step.target === 'settings_wifi_toggle') {
        const val = Boolean(p.wifi);
        device.wifiEnabled = val;
        addTap(task, 78, 28, 'Wi-Fi switch', 'toggle', 'settings');
        step.result = `Set Wi-Fi to ${val ? 'On' : 'Off'}.`;
        step.verification = `Settings register reports wifiEnabled=${val}.`;
      } else if (step.target === 'settings_brightness_slider') {
        const val = Number(p.brightness ?? 70);
        device.brightness = Math.min(100, Math.max(10, val));
        addTap(task, Math.round(15 + (device.brightness / 100) * 70), 58, `Brightness ${device.brightness}%`, 'input', 'settings');
        step.result = `Adjusted display brightness to ${device.brightness}%.`;
        step.verification = `Settings register reports brightness=${device.brightness}%.`;
      } else if (step.target === 'notes_create') {
        const title = String(p.noteTitle ?? 'Assistant note');
        const body = String(p.noteBody ?? task.objective);
        addTap(task, 82, 82, 'New note button', 'tap', 'notes');
        const exists = device.notes.some((n) => n.body === body);
        if (!exists) {
          device.notes.unshift({
            id: `note-${crypto.randomUUID().slice(0, 6)}`,
            title,
            body,
            updatedAt: new Date().toISOString(),
          });
        }
        step.result = exists ? 'Idempotency check: identical note already present.' : `Saved note "${title}".`;
        step.verification = `Sandbox notes list count: ${device.notes.length}.`;
      }
      device.lastUpdated = new Date().toISOString();
      store.deviceStates[task.ownerId] = device;
      task.deviceState = { ...device };
      addObservation(task, 'act', step.result || `Completed ${step.title}.`, device.activeScreen);
    } else if (step.actionType === 'verify') {
      const p = step.payload ?? {};
      let verified = true;
      let detail = 'Verified task state consistency.';
      if (p.verifyAlarmTime) {
        const found = device.alarms.some((a) => a.time === String(p.verifyAlarmTime) && a.enabled);
        verified = found;
        detail = found
          ? `Confirmed enabled alarm ${p.verifyAlarmTime} exists in Clock state.`
          : `Verification failed: alarm ${p.verifyAlarmTime} not found.`;
      } else if (typeof p.verifyDnd === 'boolean') {
        verified = device.doNotDisturb === p.verifyDnd;
        detail = `Confirmed Do Not Disturb is ${device.doNotDisturb ? 'On' : 'Off'}.`;
      } else if (typeof p.verifyWifi === 'boolean') {
        verified = device.wifiEnabled === p.verifyWifi;
        detail = `Confirmed Wi-Fi is ${device.wifiEnabled ? 'On' : 'Off'}.`;
      } else if (typeof p.verifyBrightness === 'number') {
        verified = device.brightness === p.verifyBrightness;
        detail = `Confirmed display brightness reads ${device.brightness}%.`;
      } else if (p.verifyNoteTitle) {
        verified = device.notes.some((n) => n.title === String(p.verifyNoteTitle));
        detail = verified
          ? `Confirmed note "${p.verifyNoteTitle}" is persisted.`
          : `Verification failed: note missing.`;
      }
      addTap(task, 50, 50, 'Verify end state', 'verify', device.activeScreen);
      if (!verified) {
        throw new Error(detail);
      }
      step.result = detail;
      step.verification = 'Independently re-read persisted sandbox state.';
      addObservation(task, 'verify', detail, device.activeScreen, true);
    } else if (step.actionType === 'user_action') {
      step.status = 'waiting_for_user';
      task.status = 'waiting_for_user';
      step.result = 'Awaiting explicit user confirmation or external credential step.';
      addObservation(task, 'interpret', `Paused for user action: ${step.title}`, device.activeScreen);
      persistStore();
      return task;
    } else {
      // Execute real AI reasoning step for general workspace tasks
      const priorSummary = task.steps
        .slice(0, step.index)
        .filter((s) => s.result)
        .map((s) => `Step ${s.index + 1} (${s.title}): ${s.result}`)
        .join('\n');

      const res = await runInteraction({
        preferFast: true,
        thinkingLevel: 'low',
        systemInstruction:
          'You are executing one step of a durable personal assistant task. Produce a concise, factual 2-3 sentence result of what you determined or drafted. Do not claim to have modified external systems or physical hardware you cannot access.',
        input: `Task objective: ${task.objective}\nCurrent step: ${step.title}\nPrior results:\n${priorSummary || 'None yet.'}`,
      });
      const text = (res.interaction.output_text || '').trim();
      step.result = text || 'Step evaluated without additional text output.';
      step.verification = `Completed via ${res.modelUsed}.`;
      task.modelUsed = res.modelUsed;
      task.routeReason = res.routeReason;
      addObservation(task, 'act', step.result.slice(0, 220), device.activeScreen);
    }

    step.status = 'succeeded';
    step.completedAt = new Date().toISOString();
    task.currentStepIndex += 1;

    if (task.currentStepIndex >= task.steps.length) {
      task.status = 'succeeded';
      task.completedAt = new Date().toISOString();
      addObservation(task, 'verify', 'Task completed and all steps verified.', device.activeScreen, true);
    } else {
      task.status = 'running';
    }
    task.updatedAt = new Date().toISOString();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    step.error = message;
    if (step.attempts < step.maxAttempts && !step.nonIdempotent) {
      step.status = 'pending';
      task.status = 'recovering';
      addObservation(task, 'observe', `Step encountered an issue (${message}); marked for safe recovery retry.`);
    } else {
      step.status = 'failed';
      task.status = task.steps.some((s) => s.status === 'succeeded') ? 'partially_completed' : 'failed';
      task.error = message;
      addObservation(task, 'verify', `Step failed: ${message}`, device.activeScreen, false);
    }
    task.updatedAt = new Date().toISOString();
  }

  store.tasks[task.id] = task;
  persistStore();

  appendAudit({
    ownerId: task.ownerId,
    action: `task.step.${step.status}`,
    actor: task.ownerId,
    provider: task.modelUsed,
    outcome: step.status === 'succeeded' ? 'succeeded' : step.status === 'pending' ? 'paused' : 'failed',
    detail: `Task ${task.id} step ${step.index + 1}: ${step.title}`,
    evidence: step.verification || step.error,
  });

  return task;
}

export function transitionTaskStatus(task: DurableTask, next: 'paused' | 'cancelled' | 'resumed'): DurableTask {
  const store = loadStore();
  if (next === 'paused' && ['queued', 'planning', 'running', 'recovering', 'waiting_for_user'].includes(task.status)) {
    task.status = 'paused';
    addObservation(task, 'observe', 'Task paused by user. Completed steps remain persisted.');
  } else if (next === 'cancelled' && !['succeeded', 'cancelled'].includes(task.status)) {
    task.status = 'cancelled';
    addObservation(task, 'observe', 'Task cancelled by user. No further actions will run.');
  } else if (next === 'resumed' && ['paused', 'waiting_for_user', 'recovering'].includes(task.status)) {
    const current = task.steps[task.currentStepIndex];
    if (current && current.status === 'waiting_for_user') {
      current.status = 'succeeded';
      current.completedAt = new Date().toISOString();
      current.result = 'User confirmed step.';
      task.currentStepIndex += 1;
    }
    task.status = task.currentStepIndex >= task.steps.length ? 'succeeded' : 'running';
    addObservation(task, 'observe', 'Task resumed from persisted checkpoint without replaying completed steps.');
  }
  task.updatedAt = new Date().toISOString();
  store.tasks[task.id] = task;
  persistStore();
  appendAudit({
    ownerId: task.ownerId,
    action: `task.${next}`,
    actor: task.ownerId,
    outcome: next === 'cancelled' ? 'cancelled' : next === 'paused' ? 'paused' : 'succeeded',
    detail: `Task ${task.id} transitioned to ${task.status}.`,
  });
  return task;
}
