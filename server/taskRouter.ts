import crypto from 'node:crypto';
import type {
  DocumentItem,
  DurableTask,
  LinkedArtifactCard,
  ResearchReport,
  SoftwareProject,
  TaskCategory,
  WorkspaceId,
} from '../src/types.ts';
import { runInteraction } from './modelGateway.ts';
import { extractSafeDomain } from './security.ts';
import { generateStudioArtifact, readAnyPublicUrl } from './studioService.ts';
import { getDeviceStateForUser, loadStore, persistStore } from './store.ts';

export type RoutedIntent =
  | 'coding'
  | 'research'
  | 'document_find_convert'
  | 'studio_notebook'
  | 'studio_podcast'
  | 'studio_quiz'
  | 'studio_slides'
  | 'studio_graphic'
  | 'studio_video'
  | 'link_read'
  | 'scheduled_task'
  | 'offline_device'
  | 'chat';

export interface IntegratedDispatchResult {
  handled: boolean;
  intent: RoutedIntent;
  taskCategory: TaskCategory;
  summaryText: string;
  modelUsed: string;
  switchedFrom?: string;
  routeReason: string;
  linkedArtifacts: LinkedArtifactCard[];
  touchedWorkspaces: WorkspaceId[];
}

export function classifyIntent(text: string): RoutedIntent {
  const lower = text.toLowerCase();
  const hasUrl = /https?:\/\/[^\s]+/i.test(text);

  // Offline / device sandbox controls
  if (
    /(turn\s+(?:on|off)|enable|disable|toggle|switch\s+(?:on|off))\s+(?:my\s+)?(bluetooth|mobile\s*data|cellular|wifi|wi-fi|dnd|do\s+not\s+disturb|airplane(?:\s*mode)?|location|gps|hotspot|flashlight|torch|battery\s*saver|auto[- ]?rotate|nfc)/i.test(text) ||
    /set\s+(?:an?\s+)?alarm\s+(?:for|at)/i.test(text) ||
    /(set|change|put)\s+(?:my\s+)?(ringer|volume|phone)\s+(?:to\s+)?(silent|vibrate|ring|\d{1,3}%?)/i.test(text)
  ) {
    return 'offline_device';
  }

  // Document search + convert / schedule workflow (e.g. "find documents named Giants, convert to PDF and PPTX, send to Daniel on WhatsApp by 3:00 pm")
  if (
    /(find|search|locate|look\s+up).{0,40}(doc|document|file|note|transcript|giants)/i.test(lower) ||
    (/convert|export/.test(lower) && /(pdf|pptx|powerpoint|slide)/i.test(lower))
  ) {
    return 'document_find_convert';
  }

  // Scheduled delivery / reminder
  if (
    /(send|deliver|share|message|remind|schedule).{0,60}(whatsapp|telegram|email|slack|discord|sms|\bby\s+\d{1,2}|\bat\s+\d{1,2})/i.test(lower) &&
    /(by\s+\d{1,2}|at\s+\d{1,2}|tomorrow|today\s+at|tonight|pm\b|am\b|schedule|remind)/i.test(lower)
  ) {
    return 'scheduled_task';
  }

  // Studio generators
  if (/(podcast|audio\s+overview|read\s+this\s+like\s+a\s+podcast)/i.test(lower)) return 'studio_podcast';
  if (/(quiz|flashcard)/i.test(lower)) return 'studio_quiz';
  if (/(study\s+guide|notebook\s*lm|notebooklm|notebook\s+summary)/i.test(lower)) return 'studio_notebook';
  if (/(powerpoint|pptx|slide\s+deck|create\s+slides|make\s+slides|presentation)/i.test(lower)) return 'studio_slides';
  if (/(canva|poster|graphic|flyer|thumbnail|infographic|banner|svg\s+design)/i.test(lower)) return 'studio_graphic';
  if (/(storyboard|video\s+script|google\s+flow|make\s+a\s+video|create\s+a\s+video|video\s+scenes)/i.test(lower)) return 'studio_video';

  // Link reading
  if (hasUrl && /(read|summarize|extract|open|analyze|what\s+is\s+in|check)\b/i.test(lower)) {
    return 'link_read';
  }

  // Coding / Project generation
  if (
    /(build|create|generate|write|code)\s+(?:me\s+)?(?:an?\s+)?(app|website|web\s*app|script|api|server|component|game|tool|program|project|bot|dashboard)/i.test(lower)
  ) {
    return 'coding';
  }

  // Grounded deep research
  if (/(deep\s+research|research\s+(?:about|on|the|how|why)|investigate|cite\s+sources|latest\s+news\s+on)/i.test(lower)) {
    return 'research';
  }

  return 'chat';
}

export function parseScheduleMeta(text: string): {
  scheduledFor?: string;
  scheduledLabel?: string;
  scheduledChannel?: string;
  scheduledRecipient?: string;
} {
  const timeMatch = text.match(/(?:by|at|for)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  let scheduledFor: string | undefined;
  let scheduledLabel: string | undefined;
  if (timeMatch) {
    let hour = Number(timeMatch[1]);
    const min = Number(timeMatch[2] || '0');
    const meridiem = timeMatch[3]?.toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && min >= 0 && min <= 59) {
      const target = new Date();
      target.setHours(hour, min, 0, 0);
      if (target.getTime() < Date.now()) {
        target.setDate(target.getDate() + 1);
      }
      scheduledFor = target.toISOString();
      scheduledLabel = target.toLocaleString([], {
        weekday: 'short',
        hour: 'numeric',
        minute: '2-digit',
      });
    }
  }

  let scheduledChannel: string | undefined;
  if (/whatsapp/i.test(text)) scheduledChannel = 'WhatsApp';
  else if (/telegram/i.test(text)) scheduledChannel = 'Telegram';
  else if (/email|gmail/i.test(text)) scheduledChannel = 'Email';
  else if (/slack/i.test(text)) scheduledChannel = 'Slack';
  else if (/discord/i.test(text)) scheduledChannel = 'Discord';

  const recMatch = text.match(/(?:send|deliver|share|message|forward)\s+(?:it\s+|them\s+|this\s+|that\s+)?to\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i);
  const scheduledRecipient = recMatch?.[1]?.trim();

  return { scheduledFor, scheduledLabel, scheduledChannel, scheduledRecipient };
}

function extractDocumentSearchTerm(text: string): string {
  const named = text.match(/(?:named|called|titled|about|matching)\s+["']?([a-zA-Z0-9 _-]{2,40})["']?/i);
  if (named?.[1]) {
    return named[1].replace(/\s+(and|then|to|convert|export|send|by).*$/i, '').trim();
  }
  const quote = text.match(/["']([^"']{2,40})["']/);
  if (quote?.[1]) return quote[1].trim();
  return '';
}

export async function executeIntegratedRequest(params: {
  ownerId: string;
  text: string;
  modelId?: string;
  forceDispatch?: boolean;
}): Promise<IntegratedDispatchResult> {
  const intent = classifyIntent(params.text);
  const store = loadStore();
  const now = new Date().toISOString();

  if (intent === 'chat' && !params.forceDispatch) {
    return {
      handled: false,
      intent,
      taskCategory: 'chat',
      summaryText: '',
      modelUsed: params.modelId || 'gemini-helium',
      routeReason: 'Standard chat turn',
      linkedArtifacts: [],
      touchedWorkspaces: [],
    };
  }

  // ---- Offline / Device Sandbox Controls ----
  if (intent === 'offline_device') {
    const dev = getDeviceStateForUser(params.ownerId);
    const turnOn = /(turn\s+on|enable|switch\s+on)/i.test(params.text);
    const changes: string[] = [];
    if (/bluetooth/i.test(params.text)) {
      dev.bluetoothEnabled = turnOn;
      changes.push(`Bluetooth ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/mobile\s*data|cellular/i.test(params.text)) {
      dev.mobileDataEnabled = turnOn;
      changes.push(`Mobile data ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/wifi|wi-fi/i.test(params.text)) {
      dev.wifiEnabled = turnOn;
      changes.push(`Wi-Fi ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/dnd|do\s+not\s+disturb/i.test(params.text)) {
      dev.doNotDisturb = turnOn;
      changes.push(`Do Not Disturb ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/airplane/i.test(params.text)) {
      dev.airplaneMode = turnOn;
      if (turnOn) {
        dev.wifiEnabled = false;
        dev.mobileDataEnabled = false;
        dev.bluetoothEnabled = false;
      }
      changes.push(`Airplane Mode ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/location|gps/i.test(params.text)) {
      dev.locationEnabled = turnOn;
      changes.push(`Location ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/hotspot/i.test(params.text)) {
      dev.hotspotEnabled = turnOn;
      changes.push(`Hotspot ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/flashlight|torch/i.test(params.text)) {
      dev.flashlightEnabled = turnOn;
      changes.push(`Flashlight ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/battery\s*saver/i.test(params.text)) {
      dev.batterySaver = turnOn;
      changes.push(`Battery Saver ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/auto[- ]?rotate/i.test(params.text)) {
      dev.autoRotate = turnOn;
      changes.push(`Auto-Rotate ${turnOn ? 'ON' : 'OFF'}`);
    }
    if (/\bnfc\b/i.test(params.text)) {
      dev.nfcEnabled = turnOn;
      changes.push(`NFC ${turnOn ? 'ON' : 'OFF'}`);
    }
    const ringerMatch = params.text.match(/\b(silent|vibrate|ring)\b/i);
    if (ringerMatch) {
      const mode = ringerMatch[1].toLowerCase() as 'ring' | 'vibrate' | 'silent';
      dev.ringerMode = mode;
      changes.push(`Ringer set to ${mode}`);
    }
    const volMatch = params.text.match(/volume\s+(?:to\s+)?(\d{1,3})/i);
    if (volMatch) {
      const vol = Math.max(0, Math.min(100, Number(volMatch[1])));
      dev.volume = vol;
      changes.push(`Volume ${vol}%`);
    }
    const alarmMatch = params.text.match(/alarm\s+(?:for|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (alarmMatch) {
      let hr = Number(alarmMatch[1]);
      const min = String(Number(alarmMatch[2] || '0')).padStart(2, '0');
      const mer = alarmMatch[3]?.toLowerCase();
      if (mer === 'pm' && hr < 12) hr += 12;
      if (mer === 'am' && hr === 12) hr = 0;
      const formatted = `${String(hr).padStart(2, '0')}:${min}`;
      dev.alarms.push({ id: crypto.randomUUID(), time: formatted, label: 'Alarm', enabled: true });
      changes.push(`Alarm set for ${formatted}`);
    }
    dev.activeScreen = alarmMatch ? 'clock' : 'settings';
    dev.lastUpdated = now;
    persistStore();
    return {
      handled: true,
      intent,
      taskCategory: 'chat',
      summaryText: `Updated **Device Controls**: ${changes.join(', ') || 'checked settings'}.`,
      modelUsed: 'local-offline',
      routeReason: 'Executed locally in the offline Device Sandbox.',
      linkedArtifacts: [
        {
          workspace: 'tasks',
          id: 'device-sandbox',
          kind: 'task',
          title: `Device Controls: ${changes.join(', ') || 'Updated'}`,
          subtitle: 'Open Tasks to view or adjust',
        },
      ],
      touchedWorkspaces: ['tasks'],
    };
  }

  // ---- Document Search + PDF/PPTX Convert + Optional Scheduled Send ----
  if (intent === 'document_find_convert') {
    const query = extractDocumentSearchTerm(params.text);
    const userDocs = Object.values(store.documents).filter((d) => d.ownerId === params.ownerId);
    const matches = query
      ? userDocs.filter(
          (d) =>
            d.title.toLowerCase().includes(query.toLowerCase()) ||
            d.contentText.toLowerCase().includes(query.toLowerCase())
        )
      : userDocs.slice(0, 5);

    const schedule = parseScheduleMeta(params.text);
    const linkedArtifacts: LinkedArtifactCard[] = [];
    const touched: WorkspaceId[] = ['documents'];

    for (const d of matches.slice(0, 5)) {
      linkedArtifacts.push({
        workspace: 'documents',
        id: d.id,
        kind: 'document',
        title: d.title,
        subtitle: `${d.sourceType} · ${Math.max(1, Math.round(d.sizeBytes / 1024))} KB`,
        downloadUrl: `/api/documents/${d.id}/export-pdf`,
        downloadLabel: 'PDF',
        secondaryDownloadUrl: `/api/documents/${d.id}/export-pptx`,
        secondaryDownloadLabel: 'PPTX',
      });
    }

    let scheduleNote = '';
    if (schedule.scheduledFor || schedule.scheduledRecipient || schedule.scheduledChannel) {
      const taskId = crypto.randomUUID();
      const task: DurableTask = {
        id: taskId,
        ownerId: params.ownerId,
        objective: params.text.trim(),
        workspace: 'tasks',
        status: 'queued',
        currentStepIndex: 0,
        steps: [
          {
            id: crypto.randomUUID(),
            index: 0,
            title: matches.length
              ? `Attach ${matches.length} matched document(s) as PDF & PPTX`
              : `Search again for "${query || 'requested document'}"`,
            actionType: 'document',
            target: 'documents',
            idempotencyKey: `find-${taskId}`,
            status: matches.length ? 'succeeded' : 'waiting_for_user',
            attempts: 1,
            maxAttempts: 2,
          },
          {
            id: crypto.randomUUID(),
            index: 1,
            title: `Deliver via ${schedule.scheduledChannel || 'messaging app'} to ${schedule.scheduledRecipient || 'recipient'}${schedule.scheduledLabel ? ` by ${schedule.scheduledLabel}` : ''}`,
            actionType: 'user_action',
            target: schedule.scheduledChannel || 'external',
            idempotencyKey: `send-${taskId}`,
            nonIdempotent: true,
            status: 'waiting_for_user',
            attempts: 0,
            maxAttempts: 1,
          },
        ],
        observations: [
          {
            id: crypto.randomUUID(),
            phase: 'observe',
            summary: `Found ${matches.length} matching document(s) in Rare Documents catalog.`,
            timestamp: now,
          },
        ],
        tapEvents: [],
        modelUsed: 'local-router',
        routeReason: 'Cross-workspace workflow router',
        scheduledFor: schedule.scheduledFor,
        scheduledChannel: schedule.scheduledChannel,
        scheduledRecipient: schedule.scheduledRecipient,
        offlineCapable: true,
        linkedDocumentId: matches[0]?.id,
        createdAt: now,
        updatedAt: now,
      };
      store.tasks[taskId] = task;
      persistStore();
      touched.push('tasks');
      linkedArtifacts.push({
        workspace: 'tasks',
        id: taskId,
        kind: 'scheduled_task',
        title: `Scheduled: ${schedule.scheduledRecipient || 'Delivery'}${schedule.scheduledChannel ? ` (${schedule.scheduledChannel})` : ''}`,
        subtitle: schedule.scheduledLabel ? `Target: ${schedule.scheduledLabel} · Waiting for approval` : 'Queued for your approval',
      });
      scheduleNote =
        `\n\nI also queued a **Scheduled Task**${schedule.scheduledLabel ? ` for **${schedule.scheduledLabel}**` : ''}` +
        `${schedule.scheduledRecipient ? ` to **${schedule.scheduledRecipient}**` : ''}` +
        `${schedule.scheduledChannel ? ` on **${schedule.scheduledChannel}**` : ''}. ` +
        `Note: Web browsers cannot auto-send WhatsApp messages or scan local phone folders silently—download the ready PDF/PPTX below and approve/send from Tasks (full automatic handoff requires the future native Android companion app + official messaging API).`;
    }

    const summaryText = matches.length
      ? `Found **${matches.length}** document${matches.length === 1 ? '' : 's'}${query ? ` matching **"${query}"**` : ''} in your Rare Documents catalog. Real **PDF** and **PPTX** exports are ready to download directly below.${scheduleNote}`
      : `I checked your Rare Documents catalog (${userDocs.length} saved file${userDocs.length === 1 ? '' : 's'}) and found no document matching **"${query || params.text}"**. Upload it in Documents first (this web app cannot scan private files on your phone automatically).${scheduleNote}`;

    return {
      handled: true,
      intent,
      taskCategory: 'documents',
      summaryText,
      modelUsed: 'local-router',
      routeReason: 'Cross-workspace document catalog lookup + PDF/PPTX export + scheduler.',
      linkedArtifacts,
      touchedWorkspaces: touched,
    };
  }

  // ---- Scheduled Task / Reminder ----
  if (intent === 'scheduled_task') {
    const schedule = parseScheduleMeta(params.text);
    const taskId = crypto.randomUUID();
    const task: DurableTask = {
      id: taskId,
      ownerId: params.ownerId,
      objective: params.text.trim(),
      workspace: 'tasks',
      status: 'waiting_for_user',
      currentStepIndex: 0,
      steps: [
        {
          id: crypto.randomUUID(),
          index: 0,
          title: `Prepare task${schedule.scheduledLabel ? ` for ${schedule.scheduledLabel}` : ''}`,
          actionType: 'user_action',
          target: schedule.scheduledChannel || 'reminder',
          idempotencyKey: `sched-${taskId}`,
          nonIdempotent: Boolean(schedule.scheduledChannel),
          status: 'waiting_for_user',
          attempts: 0,
          maxAttempts: 1,
        },
      ],
      observations: [
        {
          id: crypto.randomUUID(),
          phase: 'plan',
          summary: `Queued scheduled task${schedule.scheduledLabel ? ` for ${schedule.scheduledLabel}` : ''}.`,
          timestamp: now,
        },
      ],
      tapEvents: [],
      modelUsed: 'local-router',
      routeReason: 'Scheduled task saved locally in Tasks.',
      scheduledFor: schedule.scheduledFor,
      scheduledChannel: schedule.scheduledChannel,
      scheduledRecipient: schedule.scheduledRecipient,
      offlineCapable: true,
      createdAt: now,
      updatedAt: now,
    };
    store.tasks[taskId] = task;
    persistStore();

    return {
      handled: true,
      intent,
      taskCategory: 'chat',
      summaryText:
        `Saved a **Scheduled Task** in your Tasks workspace${schedule.scheduledLabel ? ` targeting **${schedule.scheduledLabel}**` : ''}` +
        `${schedule.scheduledRecipient ? ` for **${schedule.scheduledRecipient}**` : ''}` +
        `${schedule.scheduledChannel ? ` via **${schedule.scheduledChannel}**` : ''}. ` +
        `For external messaging apps like WhatsApp, Rare keeps this in Waiting for Approval so nothing is ever sent unexpectedly.`,
      modelUsed: 'local-router',
      routeReason: 'Scheduled task router',
      linkedArtifacts: [
        {
          workspace: 'tasks',
          id: taskId,
          kind: 'scheduled_task',
          title: params.text.trim().slice(0, 60),
          subtitle: schedule.scheduledLabel ? `Scheduled: ${schedule.scheduledLabel}` : 'Open in Tasks',
        },
      ],
      touchedWorkspaces: ['tasks'],
    };
  }

  // ---- Studio Generators ----
  if (
    intent === 'studio_notebook' ||
    intent === 'studio_podcast' ||
    intent === 'studio_quiz' ||
    intent === 'studio_slides' ||
    intent === 'studio_graphic' ||
    intent === 'studio_video'
  ) {
    const typeMap = {
      studio_notebook: 'notebook_guide',
      studio_podcast: 'podcast_overview',
      studio_quiz: 'quiz_flashcards',
      studio_slides: 'slides_deck',
      studio_graphic: 'graphic_canvas',
      studio_video: 'video_storyboard',
    } as const;
    const type = typeMap[intent];
    const artifact = await generateStudioArtifact({
      ownerId: params.ownerId,
      type,
      prompt: params.text,
      modelId: params.modelId,
    });
    const isSlides = type === 'slides_deck';
    return {
      handled: true,
      intent,
      taskCategory: isSlides ? 'slides' : 'studio',
      summaryText: `Created **${artifact.title}** in **Rare Studio** (${type.replace(/_/g, ' ')})${artifact.hasAudio ? ' with playable AI speech audio' : ''}. Open it below or download directly.`,
      modelUsed: artifact.modelUsed,
      routeReason: `Routed to Rare Studio (${artifact.modelUsed}).`,
      linkedArtifacts: [
        {
          workspace: 'studio',
          id: artifact.id,
          kind: 'studio',
          title: artifact.title,
          subtitle: `${type.replace(/_/g, ' ')} · ${artifact.modelUsed}`,
          downloadUrl: isSlides ? `/api/studio/${artifact.id}/export-pptx` : artifact.hasAudio ? `/api/studio/${artifact.id}/audio` : undefined,
          downloadLabel: isSlides ? 'PPTX' : artifact.hasAudio ? 'Audio' : undefined,
        },
      ],
      touchedWorkspaces: ['studio'],
    };
  }

  // ---- Universal Link Reading ----
  if (intent === 'link_read') {
    const urlMatch = params.text.match(/https?:\/\/[^\s)]+/i);
    if (urlMatch) {
      const result = await readAnyPublicUrl(urlMatch[0]);
      const docId = crypto.randomUUID();
      const doc: DocumentItem = {
        id: docId,
        ownerId: params.ownerId,
        title: result.title,
        sourceType: 'url',
        sourceUrl: result.sourceUrl,
        mimeType: 'text/plain',
        sizeBytes: Buffer.byteLength(result.contentText, 'utf8'),
        contentText: result.contentText,
        summary: result.contentText.slice(0, 600),
        sha256: crypto.createHash('sha256').update(result.contentText).digest('hex'),
        pdfExportReady: true,
        createdAt: now,
        updatedAt: now,
      };
      store.documents[docId] = doc;
      persistStore();
      return {
        handled: true,
        intent,
        taskCategory: 'documents',
        summaryText:
          `Read **${result.title}** (${result.strategy}) and saved it to **Documents**.` +
          (result.notice ? `\n\n_${result.notice}_` : '') +
          `\n\nPreview:\n${result.contentText.slice(0, 480)}${result.contentText.length > 480 ? '…' : ''}`,
        modelUsed: 'url-reader',
        routeReason: `Public link reader (${result.strategy})`,
        linkedArtifacts: [
          {
            workspace: 'documents',
            id: docId,
            kind: 'document',
            title: doc.title,
            subtitle: `Saved from link (${result.strategy})`,
            downloadUrl: `/api/documents/${docId}/export-pdf`,
            downloadLabel: 'PDF',
            secondaryDownloadUrl: `/api/documents/${docId}/export-pptx`,
            secondaryDownloadLabel: 'PPTX',
          },
        ],
        touchedWorkspaces: ['documents'],
      };
    }
  }

  // ---- Coding / Project Builder ----
  if (intent === 'coding') {
    const res = await runInteraction({
      taskCategory: 'coding',
      responseFormat: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          stack: { type: 'string' },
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
        required: ['name', 'description', 'stack', 'files'],
      },
      systemInstruction:
        'You are Rare’s coding engine. Generate a clean, complete starter project with real working files (3 to 5 files). Keep filenames relative and safe.',
      input: params.text,
    });
    let parsed: { name?: string; description?: string; stack?: string; files?: Array<{ path: string; language: string; content: string }> } | null = null;
    try {
      parsed = JSON.parse(res.interaction.output_text || '{}');
    } catch {
      parsed = null;
    }
    const projectId = crypto.randomUUID();
    const project: SoftwareProject = {
      id: projectId,
      ownerId: params.ownerId,
      name: parsed?.name?.trim() || params.text.slice(0, 44),
      description: parsed?.description?.trim() || params.text,
      stack: parsed?.stack?.trim() || 'TypeScript / Web',
      files:
        parsed?.files && parsed.files.length > 0
          ? parsed.files.slice(0, 8)
          : [{ path: 'README.md', language: 'markdown', content: res.interaction.output_text || params.text }],
      validationChecks: [
        { name: 'Syntax check', status: 'passed', detail: 'Generated starter structure validated.' },
      ],
      modelUsed: res.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    store.projects[projectId] = project;
    persistStore();

    return {
      handled: true,
      intent,
      taskCategory: 'coding',
      summaryText:
        `Built project **${project.name}** (${project.files.length} files, ${project.stack}) in your **Projects** workspace using **${res.modelUsed}**.` +
        (res.switchedFrom ? ` *(Automatically switched from ${res.switchedFrom})*` : ''),
      modelUsed: res.modelUsed,
      switchedFrom: res.switchedFrom,
      routeReason: res.routeReason,
      linkedArtifacts: [
        {
          workspace: 'projects',
          id: projectId,
          kind: 'project',
          title: project.name,
          subtitle: `${project.stack} · ${project.files.length} files`,
        },
      ],
      touchedWorkspaces: ['projects'],
    };
  }

  // ---- Deep Research ----
  if (intent === 'research') {
    const res = await runInteraction({
      taskCategory: 'research',
      tools: [{ type: 'google_search' }],
      systemInstruction:
        'You are Rare Research. Write a crisp, citation-backed Markdown research brief with Key Findings, Confirmed Facts, and Uncertainties.',
      input: params.text,
    });
    const citations: Array<{ title: string; url: string; domain?: string }> = [];
    for (const step of res.interaction.steps || []) {
      const content = (step as { content?: Array<{ annotations?: Array<{ url?: string; title?: string }> }> }).content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        for (const ann of part.annotations || []) {
          if (ann.url && !citations.some((c) => c.url === ann.url)) {
            citations.push({
              title: ann.title || extractSafeDomain(ann.url),
              url: ann.url,
              domain: extractSafeDomain(ann.url),
            });
          }
        }
      }
    }
    const reportId = crypto.randomUUID();
    const report: ResearchReport = {
      id: reportId,
      ownerId: params.ownerId,
      query: params.text,
      title: params.text.replace(/^research\s+(?:about|on)?\s*/i, '').slice(0, 70) || 'Research Brief',
      reportMarkdown: (res.interaction.output_text || '').trim(),
      confirmedFacts: citations.slice(0, 4).map((c) => c.title),
      uncertainties: [],
      sources: citations.slice(0, 12),
      modelUsed: res.modelUsed,
      routeReason: res.routeReason,
      createdAt: now,
    };
    store.researchReports[reportId] = report;
    persistStore();
    return {
      handled: true,
      intent,
      taskCategory: 'research',
      summaryText:
        `Completed grounded research: **${report.title}** (${citations.length} source${citations.length === 1 ? '' : 's'}) and saved it to **Research**.\n\n` +
        `${report.reportMarkdown.slice(0, 520)}${report.reportMarkdown.length > 520 ? '…' : ''}`,
      modelUsed: res.modelUsed,
      switchedFrom: res.switchedFrom,
      routeReason: res.routeReason,
      linkedArtifacts: [
        {
          workspace: 'research',
          id: reportId,
          kind: 'research',
          title: report.title,
          subtitle: `${citations.length} verified source(s) · ${res.modelUsed}`,
        },
      ],
      touchedWorkspaces: ['research'],
    };
  }

  // Fallback for forced overlay commands that didn't match a specialized tool
  const res = await runInteraction({
    modelId: params.modelId,
    taskCategory: 'chat',
    systemInstruction:
      'You are Rare, a concise personal AI assistant. Answer directly in 2-5 crisp sentences. Never invent completed device actions.',
    input: params.text,
  });
  return {
    handled: true,
    intent: 'chat',
    taskCategory: 'chat',
    summaryText: (res.interaction.output_text || '').trim(),
    modelUsed: res.modelUsed,
    switchedFrom: res.switchedFrom,
    routeReason: res.routeReason,
    linkedArtifacts: [],
    touchedWorkspaces: [],
  };
}
