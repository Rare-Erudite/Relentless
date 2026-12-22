import crypto from 'node:crypto';
import type {
  DocumentItem,
  StudioArtifact,
  StudioArtifactType,
  StudioScene,
  StudioSlide,
} from '../src/types.ts';
import { runInteraction, synthesizeSpeechAudio } from './modelGateway.ts';
import { extractSafeDomain, stripHtmlToText, validateExternalUrl } from './security.ts';
import { loadStore, persistStore, saveBinaryDocument } from './store.ts';

export function sanitizeSvgMarkup(raw: string): string {
  const match = raw.match(/<svg[\s\S]*?<\/svg>/i);
  let svg = match ? match[0] : '';
  if (!svg) return '';
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*(?:"javascript:[^"]*"|'javascript:[^']*')/gi, '');
  if (!/viewBox=/i.test(svg)) {
    svg = svg.replace(/<svg/i, '<svg viewBox="0 0 1200 675"');
  }
  if (!/xmlns=/i.test(svg)) {
    svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svg;
}

function buildFallbackGraphicSvg(title: string, subtitle: string, palette: string): string {
  const palettes: Record<string, [string, string, string, string]> = {
    blue: ['#061332', '#1D4ED8', '#38BDF8', '#FFFFFF'],
    purple: ['#120826', '#6D28D9', '#E879F9', '#FFFFFF'],
    red: ['#1F060B', '#DC2626', '#FB7185', '#FFFFFF'],
    green: ['#051E16', '#059669', '#34D399', '#FFFFFF'],
    yellow: ['#1E1603', '#CA8A04', '#FDE047', '#FFFFFF'],
  };
  const [bg, mid, accent, fg] = palettes[palette] || palettes.blue;
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 675" width="1200" height="675">
  <defs>
    <linearGradient id="rareBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}"/>
      <stop offset="60%" stop-color="${mid}"/>
      <stop offset="100%" stop-color="${bg}"/>
    </linearGradient>
    <radialGradient id="rareGlow" cx="82%" cy="22%" r="48%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="${bg}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="675" fill="url(#rareBg)"/>
  <rect width="1200" height="675" fill="url(#rareGlow)"/>
  <g stroke="${accent}" stroke-opacity="0.2" stroke-width="1">
    <line x1="80" y1="80" x2="1120" y2="80"/>
    <line x1="80" y1="595" x2="1120" y2="595"/>
    <circle cx="960" cy="340" r="190" fill="none" stroke-width="2"/>
    <circle cx="960" cy="340" r="120" fill="none" stroke-opacity="0.35"/>
  </g>
  <rect x="80" y="160" width="96" height="8" rx="4" fill="${accent}"/>
  <text x="80" y="255" font-family="Arial, sans-serif" font-size="60" font-weight="700" fill="${fg}">${esc(title.slice(0, 34))}</text>
  <text x="80" y="325" font-family="Arial, sans-serif" font-size="28" fill="#E2E8F0">${esc(subtitle.slice(0, 62))}</text>
  <text x="80" y="555" font-family="Arial, sans-serif" font-size="20" letter-spacing="3" fill="${accent}">RARE STUDIO</text>
</svg>`;
}

function buildSourceContext(docs: DocumentItem[]): string {
  if (!docs.length) return '';
  return docs
    .slice(0, 5)
    .map((d, i) => `SOURCE ${i + 1}: ${d.title}\n${(d.summary || d.contentText).slice(0, 5000)}`)
    .join('\n\n---\n\n');
}

function tryParseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      try {
        return JSON.parse(fenced[1].trim()) as T;
      } catch {
        return null;
      }
    }
    const obj = text.match(/\{[\s\S]*\}/);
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

export async function generateStudioArtifact(params: {
  ownerId: string;
  type: StudioArtifactType;
  title?: string;
  prompt: string;
  sourceDocumentIds?: string[];
  palette?: string;
  modelId?: string;
}): Promise<StudioArtifact> {
  const store = loadStore();
  const docs = (params.sourceDocumentIds || [])
    .map((id) => store.documents[id])
    .filter((d): d is DocumentItem => Boolean(d && d.ownerId === params.ownerId));
  const sourceText = buildSourceContext(docs);
  const now = new Date().toISOString();
  const artifactId = crypto.randomUUID();
  const resolvedTitle =
    params.title?.trim() ||
    params.prompt.trim().slice(0, 56) ||
    `Rare Studio ${params.type.replace(/_/g, ' ')}`;

  if (params.type === 'notebook_guide') {
    const res = await runInteraction({
      modelId: params.modelId,
      taskCategory: 'studio',
      systemInstruction:
        'You are Rare Studio. Write a crisp, well-structured Study Guide with Executive Overview, Key Concepts, Detailed Breakdown, Important Quotes/Facts, and Suggested Follow-up Questions in clean Markdown.',
      input: `${sourceText ? `SOURCES:\n${sourceText}\n\n` : ''}USER REQUEST: ${params.prompt}`,
    });
    const artifact: StudioArtifact = {
      id: artifactId,
      ownerId: params.ownerId,
      type: params.type,
      title: resolvedTitle,
      sourceDocumentIds: docs.map((d) => d.id),
      prompt: params.prompt,
      contentMarkdown: (res.interaction.output_text || '').trim() || 'No content generated.',
      modelUsed: res.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    store.studioArtifacts[artifactId] = artifact;
    persistStore();
    return artifact;
  }

  if (params.type === 'podcast_overview') {
    const res = await runInteraction({
      modelId: params.modelId,
      taskCategory: 'studio',
      systemInstruction:
        'You are Rare Studio (Podcast Audio Overview). Write an engaging, natural 2-minute spoken audio script (no markdown formatting symbols, no stage directions) summarizing the topic or sources clearly so it sounds great read aloud.',
      input: `${sourceText ? `SOURCES:\n${sourceText}\n\n` : ''}TOPIC / REQUEST: ${params.prompt}`,
    });
    const script = (res.interaction.output_text || '').trim();
    let hasAudio = false;
    let audioMimeType: string | undefined;
    try {
      const audio = await synthesizeSpeechAudio(script);
      const ext = audio.mimeType.includes('mpeg') ? '.mp3' : audio.mimeType.includes('ogg') ? '.ogg' : '.wav';
      if (saveBinaryDocument(`studio-${artifactId}`, ext, audio.buffer)) {
        hasAudio = true;
        audioMimeType = audio.mimeType;
      }
    } catch {
      // Honest fallback: keep the ready-to-play script even if free TTS quota/endpoint rejects.
      hasAudio = false;
    }

    const artifact: StudioArtifact = {
      id: artifactId,
      ownerId: params.ownerId,
      type: params.type,
      title: resolvedTitle,
      sourceDocumentIds: docs.map((d) => d.id),
      prompt: params.prompt,
      contentMarkdown: script || 'Podcast script generated.',
      hasAudio,
      audioMimeType,
      modelUsed: res.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    store.studioArtifacts[artifactId] = artifact;
    persistStore();
    return artifact;
  }

  if (params.type === 'quiz_flashcards') {
    const res = await runInteraction({
      modelId: params.modelId,
      taskCategory: 'studio',
      systemInstruction:
        'Create a study set in clean Markdown with: (1) 6 Multiple-Choice Quiz questions with an Answer Key at the bottom, and (2) 8 concise Flashcards (Front / Back). Base strictly on provided sources when available.',
      input: `${sourceText ? `SOURCES:\n${sourceText}\n\n` : ''}TOPIC: ${params.prompt}`,
    });
    const artifact: StudioArtifact = {
      id: artifactId,
      ownerId: params.ownerId,
      type: params.type,
      title: resolvedTitle,
      sourceDocumentIds: docs.map((d) => d.id),
      prompt: params.prompt,
      contentMarkdown: (res.interaction.output_text || '').trim(),
      modelUsed: res.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    store.studioArtifacts[artifactId] = artifact;
    persistStore();
    return artifact;
  }

  if (params.type === 'slides_deck') {
    const res = await runInteraction({
      modelId: params.modelId,
      taskCategory: 'slides',
      responseFormat: {
        type: 'object',
        properties: {
          deckTitle: { type: 'string' },
          slides: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                bullets: { type: 'array', items: { type: 'string' } },
                speakerNote: { type: 'string' },
              },
              required: ['title', 'bullets'],
            },
          },
        },
        required: ['deckTitle', 'slides'],
      },
      systemInstruction:
        'Generate a sharp, presentation-ready PowerPoint deck (6 to 8 slides). Each slide has a strong title, 3 to 5 concise bullets, and brief speaker notes.',
      input: `${sourceText ? `SOURCES:\n${sourceText}\n\n` : ''}PRESENTATION REQUEST: ${params.prompt}`,
    });
    const parsed = tryParseJson<{ deckTitle?: string; slides?: StudioSlide[] }>(res.interaction.output_text || '');
    const slides: StudioSlide[] =
      parsed?.slides && parsed.slides.length > 0
        ? parsed.slides.slice(0, 14).map((s) => ({
            title: String(s.title || 'Slide').slice(0, 90),
            bullets: Array.isArray(s.bullets) ? s.bullets.map((b) => String(b).slice(0, 220)).slice(0, 7) : [],
            speakerNote: s.speakerNote ? String(s.speakerNote).slice(0, 400) : undefined,
          }))
        : [
            {
              title: resolvedTitle,
              bullets: (res.interaction.output_text || params.prompt)
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(0, 5),
            },
          ];

    const md = slides
      .map((s, i) => `### Slide ${i + 1}: ${s.title}\n${s.bullets.map((b) => `- ${b}`).join('\n')}${s.speakerNote ? `\n\n_Notes: ${s.speakerNote}_` : ''}`)
      .join('\n\n');

    const artifact: StudioArtifact = {
      id: artifactId,
      ownerId: params.ownerId,
      type: params.type,
      title: parsed?.deckTitle?.trim() || resolvedTitle,
      sourceDocumentIds: docs.map((d) => d.id),
      prompt: params.prompt,
      contentMarkdown: md,
      slides,
      modelUsed: res.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    store.studioArtifacts[artifactId] = artifact;
    persistStore();
    return artifact;
  }

  if (params.type === 'graphic_canvas') {
    const palette = params.palette || 'blue';
    const res = await runInteraction({
      modelId: params.modelId,
      taskCategory: 'studio',
      systemInstruction:
        'You are a graphic designer creating crisp, modern SVG posters/infographics (viewBox="0 0 1200 675"). Return ONLY a valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 675" width="1200" height="675">...</svg> with rich gradients, clean typography (Arial/sans-serif), geometric accents, high contrast text, and zero script tags or external URLs.',
      input: `Design a ${palette}-themed graphic poster/slide visual for: "${resolvedTitle}". Details: ${params.prompt}`,
    });
    const cleanSvg = sanitizeSvgMarkup(res.interaction.output_text || '') || buildFallbackGraphicSvg(resolvedTitle, params.prompt, palette);
    const artifact: StudioArtifact = {
      id: artifactId,
      ownerId: params.ownerId,
      type: params.type,
      title: resolvedTitle,
      sourceDocumentIds: docs.map((d) => d.id),
      prompt: params.prompt,
      contentMarkdown: `Editable SVG graphic (${palette} palette). Edit title or SVG code directly, or export as SVG/PNG.`,
      svgMarkup: cleanSvg,
      modelUsed: res.modelUsed,
      createdAt: now,
      updatedAt: now,
    };
    store.studioArtifacts[artifactId] = artifact;
    persistStore();
    return artifact;
  }

  // video_storyboard
  const res = await runInteraction({
    modelId: params.modelId,
    taskCategory: 'studio',
    responseFormat: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        omniPrompt: { type: 'string' },
        scenes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              index: { type: 'number' },
              durationSec: { type: 'number' },
              title: { type: 'string' },
              visualPrompt: { type: 'string' },
              narration: { type: 'string' },
              cameraMove: { type: 'string' },
            },
            required: ['index', 'durationSec', 'title', 'visualPrompt', 'narration', 'cameraMove'],
          },
        },
      },
      required: ['title', 'omniPrompt', 'scenes'],
    },
    systemInstruction:
      'Design a cinematic 4 to 6 scene video storyboard with visual prompts, camera moves, durations (4-8s), narration, plus one cohesive master prompt.',
    input: `${sourceText ? `SOURCES:\n${sourceText}\n\n` : ''}VIDEO BRIEF: ${params.prompt}`,
  });

  const parsed = tryParseJson<{ title?: string; omniPrompt?: string; scenes?: StudioScene[] }>(
    res.interaction.output_text || ''
  );
  const scenes: StudioScene[] =
    parsed?.scenes && parsed.scenes.length > 0
      ? parsed.scenes.slice(0, 8).map((s, idx) => ({
          index: idx + 1,
          durationSec: Math.max(2, Math.min(20, Number(s.durationSec) || 5)),
          title: String(s.title || `Scene ${idx + 1}`),
          visualPrompt: String(s.visualPrompt || ''),
          narration: String(s.narration || ''),
          cameraMove: String(s.cameraMove || 'Slow push in'),
        }))
      : [
          {
            index: 1,
            durationSec: 6,
            title: 'Opening Shot',
            visualPrompt: params.prompt,
            narration: params.prompt,
            cameraMove: 'Wide establishing dolly in',
          },
        ];

  const md = [
    `**Master video prompt:**`,
    `> ${parsed?.omniPrompt || params.prompt}`,
    '',
    ...scenes.map(
      (s) =>
        `### Scene ${s.index}: ${s.title} (${s.durationSec}s · ${s.cameraMove})\n- **Visual:** ${s.visualPrompt}\n- **Narration:** ${s.narration}`
    ),
  ].join('\n');

  const artifact: StudioArtifact = {
    id: artifactId,
    ownerId: params.ownerId,
    type: 'video_storyboard',
    title: parsed?.title?.trim() || resolvedTitle,
    sourceDocumentIds: docs.map((d) => d.id),
    prompt: params.prompt,
    contentMarkdown: md,
    scenes,
    modelUsed: res.modelUsed,
    createdAt: now,
    updatedAt: now,
  };
  store.studioArtifacts[artifactId] = artifact;
  persistStore();
  return artifact;
}

export async function readAnyPublicUrl(rawUrl: string): Promise<{
  title: string;
  contentText: string;
  sourceUrl: string;
  strategy: string;
  notice?: string;
}> {
  const check = validateExternalUrl(rawUrl);
  if (!check.ok) {
    throw new Error(check.reason);
  }
  const url = check.url;
  const host = url.hostname.toLowerCase();
  const domain = extractSafeDomain(url.href);

  // Strategy 1: YouTube public metadata via oEmbed (never bypasses DRM/stream protection)
  if (host.includes('youtube.com') || host.includes('youtu.be')) {
    try {
      const oembed = await fetch(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url.href)}`,
        { signal: AbortSignal.timeout(10_000) }
      );
      if (oembed.ok) {
        const meta = (await oembed.json()) as { title?: string; author_name?: string; provider_name?: string };
        return {
          title: meta.title || `YouTube link (${domain})`,
          contentText: `Title: ${meta.title || 'Untitled'}\nChannel: ${meta.author_name || 'Unknown'}\nSource: ${url.href}\n\nPublic metadata was retrieved via YouTube oEmbed. Upload the audio or video file (up to 200 MB) in Documents to transcribe the full content.`,
          sourceUrl: url.href,
          strategy: 'youtube_oembed',
          notice: 'Retrieved YouTube metadata. Upload the audio or video file to transcribe the full recording.',
        };
      }
    } catch {
      // Fall through to general URL fetch / url_context
    }
  }

  // Strategy 2: Direct SSRF-safe HTTP fetch (works for public web pages, articles, JSON, plain text, Telegram t.me public posts)
  let fetchUrl = url.href;
  if (host === 't.me' && !url.searchParams.has('embed')) {
    const u = new URL(url.href);
    u.searchParams.set('embed', '1');
    fetchUrl = u.href;
  }
  try {
    const response = await fetch(fetchUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'RareAssistant/1.2 (+https://rare.local)',
        Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) {
      const ct = (response.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/') || ct.includes('json') || ct.includes('xml')) {
        const rawText = (await response.text()).slice(0, 250_000);
        const titleMatch = rawText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const ogTitleMatch = rawText.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
        const extractedTitle = (ogTitleMatch?.[1] || titleMatch?.[1] || `${domain} page`)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        const cleaned = ct.includes('html') ? stripHtmlToText(rawText) : rawText.trim();
        if (cleaned.length >= 60) {
          return {
            title: extractedTitle,
            contentText: cleaned.slice(0, 60_000),
            sourceUrl: url.href,
            strategy: host === 't.me' ? 'telegram_public_preview' : 'direct_fetch',
          };
        }
      } else if (ct.includes('audio/') || ct.includes('video/')) {
        return {
          title: url.pathname.split('/').pop() || `Media from ${domain}`,
          contentText: `Direct public media link detected (${ct}).\nURL: ${url.href}\nUse "Download media" or "Transcribe URL" to process this file directly.`,
          sourceUrl: url.href,
          strategy: 'direct_media_head',
          notice: 'This is a direct public media file. Use Transcribe URL or Direct Media Download.',
        };
      }
    }
  } catch {
    // Fall through to Gemini url_context
  }

  // Strategy 3: Gemini url_context reader for dynamic public pages
  const aiRes = await runInteraction({
    taskCategory: 'research',
    tools: [{ type: 'url_context' }],
    input: `Read the public web page at ${url.href} and extract its main title, key facts, and full readable summary. If it requires login or blocks automated access, state that honestly.`,
  });
  const text = (aiRes.interaction.output_text || '').trim();
  if (!text) {
    throw new Error('Could not read content from this URL. Login-walled or private pages cannot be fetched automatically.');
  }
  return {
    title: `Web reading: ${domain}`,
    contentText: text,
    sourceUrl: url.href,
    strategy: 'gemini_url_context',
  };
}

export async function generateFreeRasterImage(params: {
  ownerId: string;
  title?: string;
  prompt: string;
  width?: number;
  height?: number;
}): Promise<StudioArtifact> {
  const cleanPrompt = params.prompt.trim().slice(0, 600);
  if (!cleanPrompt) {
    throw new Error('Describe the image you want to generate.');
  }
  const width = Math.min(1280, Math.max(512, Math.round(params.width || 1024)));
  const height = Math.min(1280, Math.max(512, Math.round(params.height || 768)));
  const seed = Math.floor(Math.random() * 999999);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(cleanPrompt)}?width=${width}&height=${height}&nologo=true&seed=${seed}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: { 'User-Agent': 'RareAssistant/1.3' },
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) {
    throw new Error(`Free image service returned HTTP ${response.status}. Try again shortly.`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength < 1024) {
    throw new Error('Free image service returned an empty image.');
  }

  const contentType = response.headers.get('content-type') || 'image/jpeg';
  const ext = contentType.includes('png') ? '.png' : contentType.includes('webp') ? '.webp' : '.jpg';
  const artifactId = crypto.randomUUID();
  saveBinaryDocument(`studio-img-${artifactId}`, ext, buffer);

  const now = new Date().toISOString();
  const artifact: StudioArtifact = {
    id: artifactId,
    ownerId: params.ownerId,
    type: 'graphic_canvas',
    title: params.title?.trim() || cleanPrompt.slice(0, 56),
    sourceDocumentIds: [],
    prompt: cleanPrompt,
    contentMarkdown: cleanPrompt,
    imageUrl: `/api/studio/${artifactId}/image`,
    modelUsed: 'pollinations-free',
    createdAt: now,
    updatedAt: now,
  };
  const store = loadStore();
  store.studioArtifacts[artifactId] = artifact;
  persistStore();
  return artifact;
}
