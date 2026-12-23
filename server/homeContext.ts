import type { HomeContextResponse } from '../src/types.ts';
import { runInteraction } from './modelGateway.ts';
import { loadStore } from './store.ts';

function describeWmoWeather(code: number): string {
  if (code === 0) return 'clear skies';
  if (code <= 3) return 'partly cloudy';
  if (code <= 48) return 'foggy';
  if (code <= 67) return 'rainy';
  if (code <= 77) return 'snowy';
  if (code <= 82) return 'showers';
  if (code >= 95) return 'thunderstorms';
  return 'calm weather';
}

async function fetchRealWeather(lat: number, lon: number): Promise<string | undefined> {
  try {
    const res = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=temperature_2m,weather_code`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (!res.ok) return undefined;
    const data = (await res.json()) as { current?: { temperature_2m?: number; weather_code?: number } };
    const temp = data.current?.temperature_2m;
    const code = data.current?.weather_code;
    if (typeof temp !== 'number' || typeof code !== 'number') return undefined;
    return `${Math.round(temp)}°C and ${describeWmoWeather(code)}`;
  } catch {
    return undefined;
  }
}

const homeContextCache = new Map<string, { expiresAt: number; value: HomeContextResponse }>();
const HOME_CACHE_TTL_MS = 30 * 60_000;

export async function generateDynamicHomeContext(params: {
  ownerId: string;
  assistantName: string;
  preferredUserName: string;
  clientHour?: number;
  lat?: number;
  lon?: number;
}): Promise<HomeContextResponse> {
  const store = loadStore();
  const hour = typeof params.clientHour === 'number' && params.clientHour >= 0 && params.clientHour <= 23
    ? params.clientHour
    : new Date().getHours();
  const partOfDay =
    hour < 5 ? 'late night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 21 ? 'evening' : 'night';

  const weatherNote =
    typeof params.lat === 'number' && typeof params.lon === 'number'
      ? await fetchRealWeather(params.lat, params.lon)
      : undefined;

  const userThreads = Object.values(store.threads)
    .filter((t) => t.ownerId === params.ownerId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 6);
  const userDocs = Object.values(store.documents)
    .filter((d) => d.ownerId === params.ownerId)
    .slice(0, 5)
    .map((d) => d.title);
  const userProjects = Object.values(store.projects)
    .filter((p) => p.ownerId === params.ownerId)
    .slice(0, 4)
    .map((p) => p.name);
  const userStudio = Object.values(store.studioArtifacts || {})
    .filter((a) => a.ownerId === params.ownerId)
    .slice(0, 4)
    .map((a) => `${a.title} (${a.type})`);
  const userTasks = Object.values(store.tasks)
    .filter((t) => t.ownerId === params.ownerId)
    .slice(0, 4)
    .map((t) => t.objective);

  const recentUserPrompts = userThreads
    .flatMap((t) => t.messages.filter((m) => m.role === 'user').map((m) => m.text.slice(0, 90)))
    .slice(-8);

  const hasHistory =
    recentUserPrompts.length >= 2 || userDocs.length > 0 || userProjects.length > 0 || userStudio.length > 0 || userTasks.length > 0;

  const who = params.preferredUserName || '';
  const cacheKey = `${params.ownerId}|${partOfDay}|${params.assistantName}|${who}|${userDocs.length}|${userProjects.length}|${userThreads.length}|${weatherNote || ''}`;
  const cached = homeContextCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    const res = await runInteraction({
      modelId: 'auto',
      taskCategory: 'chat',
      preferFast: true,
      responseFormat: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            greeting: { type: 'string' },
            subline: { type: 'string' },
            suggestions: { type: 'array', items: { type: 'string' } },
          },
          required: ['greeting', 'subline', 'suggestions'],
        },
      },
      systemInstruction:
        'You generate the home screen greeting for a personal AI workspace. Write ONE short, warm, human greeting (max 9 words) and ONE brief natural subline (max 10 words). Do NOT mention weather unless real weather is explicitly provided below; never guess weather. Also provide 4 short, practical action suggestions (3 to 7 words each). If user history is provided, personalize suggestions to match what this person genuinely works on.',
      input: [
        `Assistant name: ${params.assistantName}`,
        `User name: ${who || '(not set yet)'}`,
        `Time of day: ${partOfDay}`,
        weatherNote ? `Real verified weather right now: ${weatherNote}` : 'Weather: unknown (do NOT mention weather)',
        hasHistory ? `Recent prompts: ${recentUserPrompts.join(' | ')}` : 'User history: brand new user (provide versatile starter suggestions)',
        userDocs.length ? `Saved documents: ${userDocs.join(', ')}` : '',
        userProjects.length ? `Projects: ${userProjects.join(', ')}` : '',
        userStudio.length ? `Studio items: ${userStudio.join(', ')}` : '',
        userTasks.length ? `Recent tasks: ${userTasks.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });

    const parsed = JSON.parse(res.interaction.output_text || '{}') as {
      greeting?: string;
      subline?: string;
      suggestions?: string[];
    };
    const greeting =
      parsed.greeting?.trim() ||
      (who ? `Good ${partOfDay}, ${who}.` : `Good ${partOfDay}.`);
    const subline =
      parsed.subline?.trim() ||
      (weatherNote ? `It's ${weatherNote} outside. What's next?` : 'What would you like to work on?');
    const suggestions = Array.isArray(parsed.suggestions) && parsed.suggestions.length > 0
      ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
      : [
          'Summarize a document or link',
          'Build slides from my notes',
          'Start a new app project',
          'Set an alarm or quick task',
        ];

    const result: HomeContextResponse = {
      greeting,
      subline,
      weatherNote,
      suggestions,
      personalized: hasHistory,
      generatedAt: new Date().toISOString(),
    };
    homeContextCache.set(cacheKey, { expiresAt: Date.now() + HOME_CACHE_TTL_MS, value: result });
    return result;
  } catch {
    return {
      greeting: who ? `Good ${partOfDay}, ${who}.` : `Good ${partOfDay}.`,
      subline: weatherNote ? `${weatherNote}. What are we working on?` : 'What would you like to do?',
      weatherNote,
      suggestions: hasHistory && userDocs[0]
        ? [
            `Turn ${userDocs[0].slice(0, 22)} into slides`,
            'Research a new topic',
            'Start a project build',
            'Plan a quick task',
          ]
        : [
            'Summarize a document or link',
            'Build slides from my notes',
            'Start a new app project',
            'Set an alarm or quick task',
          ],
      personalized: hasHistory,
      generatedAt: new Date().toISOString(),
    };
  }
}
