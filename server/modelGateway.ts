import { GoogleGenAI } from '@google/genai';
import type { ModelCapabilityEntry, TaskCategory, TaskRoutingEntry } from '../src/types.ts';
import { redactSecrets } from './security.ts';

const REQUEST_TIMEOUT_MS = 45_000;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_BREAKER_COOLDOWN_MS = 45_000;
const LIMIT_COOLDOWN_MS = 90_000;
const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const TASK_ROUTING_PRIORITY: Record<TaskCategory, string[]> = {
  coding: [
    'gemini-4-hydrogen',
    'gemini-helium',
    'openrouter/deepseek/deepseek-r1:free',
    'openrouter/qwen/qwen3-235b-a22b:free',
    'deepseek/deepseek-chat',
    'nvidia/meta/llama-3.3-70b-instruct',
    'groq/llama-3.3-70b-versatile',
    'cerebras/llama-3.3-70b',
    'sambanova/Meta-Llama-3.3-70B-Instruct',
    'github/gpt-4o-mini',
    'mistral/mistral-small-latest',
    'hf/Qwen/Qwen2.5-72B-Instruct',
    'gemini-3.5-flash-lite',
    'openrouter/meta-llama/llama-4-maverick:free',
    'openrouter/meta-llama/llama-3.3-70b-instruct:free',
    'cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    'groq/llama-3.1-8b-instant',
    'local-ollama',
  ],
  research: [
    'gemini-helium',
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
    'openrouter/deepseek/deepseek-r1:free',
    'openrouter/qwen/qwen3-235b-a22b:free',
    'cohere/command-r-plus',
    'groq/llama-3.3-70b-versatile',
  ],
  documents: [
    'gemini-helium',
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
    'openrouter/qwen/qwen3-235b-a22b:free',
    'openrouter/google/gemma-3-27b-it:free',
    'cohere/command-r-plus',
    'groq/llama-3.3-70b-versatile',
    'openrouter/meta-llama/llama-3.3-70b-instruct:free',
  ],
  studio: [
    'gemini-helium',
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
    'openrouter/meta-llama/llama-4-maverick:free',
    'openrouter/google/gemma-3-27b-it:free',
    'mistral/mistral-small-latest',
    'groq/llama-3.3-70b-versatile',
    'hf/Qwen/Qwen2.5-72B-Instruct',
  ],
  slides: [
    'gemini-helium',
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
    'groq/llama-3.3-70b-versatile',
    'mistral/mistral-small-latest',
  ],
  chat: [
    'gemini-helium',
    'gemini-3.5-flash-lite',
    'gemini-4-hydrogen',
    'groq/llama-3.3-70b-versatile',
    'openrouter/meta-llama/llama-4-maverick:free',
    'openrouter/qwen/qwen3-235b-a22b:free',
    'openrouter/google/gemma-3-27b-it:free',
    'nvidia/meta/llama-3.3-70b-instruct',
    'github/gpt-4o-mini',
    'mistral/mistral-small-latest',
    'cohere/command-r-plus',
    'deepseek/deepseek-chat',
    'cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    'groq/llama-3.1-8b-instant',
    'openrouter/meta-llama/llama-3.3-70b-instruct:free',
    'openrouter/deepseek/deepseek-r1:free',
    'cerebras/llama-3.3-70b',
    'sambanova/Meta-Llama-3.3-70B-Instruct',
    'hf/Qwen/Qwen2.5-72B-Instruct',
    'local-ollama',
  ],
  transcribe: ['gemini-3.5-transcribe'],
  tts: ['gemini-3.8-flash-lite-tts'],
  live_voice: ['gemini-4-live'],
};

const TASK_ROUTING_LABELS: Record<TaskCategory, { label: string; reason: string }> = {
  coding: { label: 'Coding & Self-Build', reason: 'Prioritizes Hydrogen & Helium for architecture and code generation, then external reasoning models.' },
  research: { label: 'Deep Research', reason: 'Selects grounding-capable Gemini models first so web citations remain verified.' },
  documents: { label: 'Documents & Analysis', reason: 'Uses large-context models for extraction, synthesis, and PDF/PPTX conversion.' },
  studio: { label: 'Studio & Creative', reason: 'Uses multimodal reasoning models for study guides, quizzes, graphics, and storyboards.' },
  slides: { label: 'Slide Decks (PPTX)', reason: 'Uses structured-JSON capable models to produce PowerPoint decks.' },
  chat: { label: 'General Chat', reason: 'Uses fast high-limit free routes and switches immediately if any model hits a cooldown.' },
  transcribe: { label: 'Audio Transcription', reason: 'Dedicated audio-to-text model (v1beta).' },
  tts: { label: 'Speech & Podcast Audio', reason: 'Dedicated free-tier text-to-speech synthesis model (v1beta).' },
  live_voice: { label: 'Live Voice Call', reason: 'Real-time streaming audio model (v1beta WebSocket).' },
};

function hasEnv(name: string): boolean {
  return Boolean(process.env[name] && process.env[name]!.trim().length > 0);
}

function hasGeminiKey(): boolean {
  return hasEnv('GEMINI_API_KEY');
}

// Module-scope Gemini SDK clients (official guidelines)
let aiClient: GoogleGenAI | null = null;
let audioAiClient: GoogleGenAI | null = null;
let liveAiClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!hasGeminiKey()) {
    throw new Error('Server AI credentials are not configured. Check GEMINI_API_KEY in Settings > Secrets.');
  }
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return aiClient;
}

export function getAudioAiClient(): GoogleGenAI {
  if (!hasGeminiKey()) {
    throw new Error('Audio AI credentials are not configured. Check GEMINI_API_KEY in Settings > Secrets.');
  }
  if (!audioAiClient) {
    audioAiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return audioAiClient;
}

export function getLiveAiClient(): GoogleGenAI {
  if (!hasGeminiKey()) {
    throw new Error('Live voice credentials are not configured. Check GEMINI_API_KEY in Settings > Secrets.');
  }
  if (!liveAiClient) {
    liveAiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return liveAiClient;
}

interface ExternalProviderSpec {
  baseUrl: string;
  apiKeyEnv: string;
  remoteModel: string;
  extraHeaders?: Record<string, string>;
}

const EXTERNAL_SPECS: Record<string, ExternalProviderSpec> = {
  'groq/llama-3.3-70b-versatile': {
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKeyEnv: 'GROQ_API_KEY',
    remoteModel: 'llama-3.3-70b-versatile',
  },
  'groq/llama-3.1-8b-instant': {
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKeyEnv: 'GROQ_API_KEY',
    remoteModel: 'llama-3.1-8b-instant',
  },
  'openrouter/meta-llama/llama-3.3-70b-instruct:free': {
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    remoteModel: 'meta-llama/llama-3.3-70b-instruct:free',
    extraHeaders: { 'X-Title': 'Rare' },
  },
  'openrouter/deepseek/deepseek-r1:free': {
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    remoteModel: 'deepseek/deepseek-r1:free',
    extraHeaders: { 'X-Title': 'Rare' },
  },
  'cerebras/llama-3.3-70b': {
    baseUrl: 'https://api.cerebras.ai/v1',
    apiKeyEnv: 'CEREBRAS_API_KEY',
    remoteModel: 'llama-3.3-70b',
  },
  'sambanova/Meta-Llama-3.3-70B-Instruct': {
    baseUrl: 'https://api.sambanova.ai/v1',
    apiKeyEnv: 'SAMBANOVA_API_KEY',
    remoteModel: 'Meta-Llama-3.3-70B-Instruct',
  },
  'hf/Qwen/Qwen2.5-72B-Instruct': {
    baseUrl: 'https://router.huggingface.co/v1',
    apiKeyEnv: 'HF_TOKEN',
    remoteModel: 'Qwen/Qwen2.5-72B-Instruct',
  },
  'openrouter/qwen/qwen3-235b-a22b:free': {
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    remoteModel: 'qwen/qwen3-235b-a22b:free',
    extraHeaders: { 'X-Title': 'Rare' },
  },
  'openrouter/meta-llama/llama-4-maverick:free': {
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    remoteModel: 'meta-llama/llama-4-maverick:free',
    extraHeaders: { 'X-Title': 'Rare' },
  },
  'openrouter/google/gemma-3-27b-it:free': {
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    remoteModel: 'google/gemma-3-27b-it:free',
    extraHeaders: { 'X-Title': 'Rare' },
  },
  'nvidia/meta/llama-3.3-70b-instruct': {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKeyEnv: 'NVIDIA_API_KEY',
    remoteModel: 'meta/llama-3.3-70b-instruct',
  },
  'mistral/mistral-small-latest': {
    baseUrl: 'https://api.mistral.ai/v1',
    apiKeyEnv: 'MISTRAL_API_KEY',
    remoteModel: 'mistral-small-latest',
  },
  'cohere/command-r-plus': {
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    apiKeyEnv: 'COHERE_API_KEY',
    remoteModel: 'command-r-plus-08-2024',
  },
  'deepseek/deepseek-chat': {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    remoteModel: 'deepseek-chat',
  },
  'github/gpt-4o-mini': {
    baseUrl: 'https://models.inference.ai.azure.com',
    apiKeyEnv: 'GITHUB_MODELS_TOKEN',
    remoteModel: 'gpt-4o-mini',
  },
  'cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast': {
    baseUrl: `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID || ''}/ai/v1`,
    apiKeyEnv: 'CLOUDFLARE_API_TOKEN',
    remoteModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  },
};

const modelRegistry: ModelCapabilityEntry[] = [
  // ---- Built-in Free-Tier Gemini Models (Active via GEMINI_API_KEY) ----
  {
    id: 'gemini-helium',
    provider: 'Google Gemini',
    label: 'Gemini Helium',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Default free-tier eligible route via official server-side Interactions API.',
    configured: hasGeminiKey(),
    envKeyHint: 'GEMINI_API_KEY',
    endpointType: 'official_sdk',
    modality: 'chat',
    failoverOrder: 1,
    capabilities: { text: true, vision: true, audio: false, tools: true, streaming: true, grounding: true },
    contextWindow: 'Large multimodal context',
    health: hasGeminiKey() ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Primary reasoning, tool calling, streaming chat, document analysis, and search-grounded research.',
    bestFor: ['research', 'documents', 'studio', 'slides', 'chat', 'coding'],
  },
  {
    id: 'gemini-4-hydrogen',
    provider: 'Google Gemini',
    label: 'Gemini 4 Hydrogen',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Secondary Gemini 4 free-tier eligible reasoning route, prioritized for coding & self-build.',
    configured: hasGeminiKey(),
    envKeyHint: 'GEMINI_API_KEY',
    endpointType: 'official_sdk',
    modality: 'chat',
    failoverOrder: 2,
    capabilities: { text: true, vision: true, audio: false, tools: true, streaming: true, grounding: true },
    contextWindow: 'Large multimodal context',
    health: hasGeminiKey() ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Default coding & self-build engine; also serves as automatic failover for Helium.',
    bestFor: ['coding', 'research', 'documents', 'studio', 'slides', 'chat'],
  },
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'Google Gemini',
    label: 'Gemini 3.5 Flash Lite',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Fast low-latency free-tier fallback route.',
    configured: hasGeminiKey(),
    envKeyHint: 'GEMINI_API_KEY',
    endpointType: 'official_sdk',
    modality: 'chat',
    failoverOrder: 3,
    capabilities: { text: true, vision: true, audio: false, tools: true, streaming: true, grounding: true },
    contextWindow: 'High-throughput context',
    health: hasGeminiKey() ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Lightweight planning, fast responses, and reliable high-limit fallback.',
    bestFor: ['chat', 'documents', 'slides'],
  },
  {
    id: 'gemini-3.5-transcribe',
    provider: 'Google Gemini',
    label: 'Gemini 3.5 Transcribe',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Audio transcription engine (v1beta audioAi client).',
    configured: hasGeminiKey(),
    envKeyHint: 'GEMINI_API_KEY',
    endpointType: 'official_sdk',
    modality: 'audio_transcribe',
    capabilities: { text: true, vision: false, audio: true, tools: false, streaming: false, grounding: false },
    contextWindow: 'Audio file upload',
    health: hasGeminiKey() ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Powers Documents audio transcription and voice-note message transcribing.',
    bestFor: ['transcribe'],
  },
  {
    id: 'gemini-4-live',
    provider: 'Google Gemini',
    label: 'Gemini 4 Live Voice',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Real-time two-way voice call model (v1beta liveAi WebSocket).',
    configured: hasGeminiKey(),
    envKeyHint: 'GEMINI_API_KEY',
    endpointType: 'official_sdk',
    modality: 'live_voice',
    capabilities: { text: true, vision: false, audio: true, tools: false, streaming: true, grounding: false },
    contextWindow: 'Real-time streaming audio',
    health: hasGeminiKey() ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Powers interactive live Voice Call mode (16kHz input, 24kHz audio output).',
    bestFor: ['live_voice'],
  },
  {
    id: 'gemini-3.8-flash-lite-tts',
    provider: 'Google Gemini',
    label: 'Gemini 3.8 Flash Lite TTS',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Spoken reply & podcast audio synthesis (v1beta).',
    configured: hasGeminiKey(),
    envKeyHint: 'GEMINI_API_KEY',
    endpointType: 'official_sdk',
    modality: 'tts',
    capabilities: { text: false, vision: false, audio: true, tools: false, streaming: true, grounding: false },
    contextWindow: 'Text-to-speech WAV',
    health: hasGeminiKey() ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Powers read-aloud responses and Studio Podcast Audio Overviews.',
    bestFor: ['tts'],
  },

  // ---- Non-Gemini FREE External Providers (Live as soon as env key is added) ----
  {
    id: 'groq/llama-3.3-70b-versatile',
    provider: 'Groq (Free Tier)',
    label: 'Llama 3.3 70B Versatile',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Free Groq Cloud tier. Add GROQ_API_KEY in Settings > Secrets to activate.',
    configured: hasEnv('GROQ_API_KEY'),
    envKeyHint: 'GROQ_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 4,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('GROQ_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Ultra-fast open-weights Llama 3.3 failover via Groq.',
  },
  {
    id: 'groq/llama-3.1-8b-instant',
    provider: 'Groq (Free Tier)',
    label: 'Llama 3.1 8B Instant',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Free Groq Cloud high-limit tier. Uses GROQ_API_KEY.',
    configured: hasEnv('GROQ_API_KEY'),
    envKeyHint: 'GROQ_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 5,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('GROQ_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'High-quota lightweight Llama failover.',
  },
  {
    id: 'openrouter/meta-llama/llama-3.3-70b-instruct:free',
    provider: 'OpenRouter Free',
    label: 'Llama 3.3 70B (:free)',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Zero-cost OpenRouter :free route. Add OPENROUTER_API_KEY in Settings > Secrets.',
    configured: hasEnv('OPENROUTER_API_KEY'),
    envKeyHint: 'OPENROUTER_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 6,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('OPENROUTER_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Strictly uses :free model IDs so no charges occur.',
  },
  {
    id: 'openrouter/deepseek/deepseek-r1:free',
    provider: 'OpenRouter Free',
    label: 'DeepSeek R1 (:free)',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Zero-cost OpenRouter reasoning route. Uses OPENROUTER_API_KEY.',
    configured: hasEnv('OPENROUTER_API_KEY'),
    envKeyHint: 'OPENROUTER_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 7,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '64K+ tokens',
    health: hasEnv('OPENROUTER_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Deep reasoning open-weights fallback.',
  },
  {
    id: 'cerebras/llama-3.3-70b',
    provider: 'Cerebras (Free Tier)',
    label: 'Cerebras Llama 3.3 70B',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Free Cerebras inference tier. Add CEREBRAS_API_KEY in Settings > Secrets.',
    configured: hasEnv('CEREBRAS_API_KEY'),
    envKeyHint: 'CEREBRAS_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 8,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('CEREBRAS_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'High-speed wafer-scale free inference fallback.',
  },
  {
    id: 'sambanova/Meta-Llama-3.3-70B-Instruct',
    provider: 'SambaNova (Free Tier)',
    label: 'SambaNova Llama 3.3 70B',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Free SambaNova Cloud tier. Add SAMBANOVA_API_KEY in Settings > Secrets.',
    configured: hasEnv('SAMBANOVA_API_KEY'),
    envKeyHint: 'SAMBANOVA_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 9,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '64K+ tokens',
    health: hasEnv('SAMBANOVA_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Optional independent cloud failover provider.',
  },
  {
    id: 'hf/Qwen/Qwen2.5-72B-Instruct',
    provider: 'Hugging Face Router',
    label: 'Qwen 2.5 72B Instruct',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Free Hugging Face serverless tier. Add HF_TOKEN in Settings > Secrets.',
    configured: hasEnv('HF_TOKEN'),
    envKeyHint: 'HF_TOKEN',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 10,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '32K tokens',
    health: hasEnv('HF_TOKEN') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Open-weights multilingual Qwen fallback via HF Router.',
  },
  {
    id: 'openrouter/qwen/qwen3-235b-a22b:free',
    provider: 'OpenRouter Free',
    label: 'Qwen 3 235B (:free)',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Zero-cost OpenRouter :free route. Uses OPENROUTER_API_KEY.',
    configured: hasEnv('OPENROUTER_API_KEY'),
    envKeyHint: 'OPENROUTER_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 11,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('OPENROUTER_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Large open-weights coding and reasoning model.',
    bestFor: ['coding', 'documents', 'research', 'chat'],
  },
  {
    id: 'openrouter/meta-llama/llama-4-maverick:free',
    provider: 'OpenRouter Free',
    label: 'Llama 4 Maverick (:free)',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Zero-cost OpenRouter :free route. Uses OPENROUTER_API_KEY.',
    configured: hasEnv('OPENROUTER_API_KEY'),
    envKeyHint: 'OPENROUTER_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 12,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('OPENROUTER_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'High-capability general and creative fallback.',
    bestFor: ['chat', 'studio', 'coding'],
  },
  {
    id: 'openrouter/google/gemma-3-27b-it:free',
    provider: 'OpenRouter Free',
    label: 'Gemma 3 27B (:free)',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Zero-cost OpenRouter :free route. Uses OPENROUTER_API_KEY.',
    configured: hasEnv('OPENROUTER_API_KEY'),
    envKeyHint: 'OPENROUTER_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 13,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '96K tokens',
    health: hasEnv('OPENROUTER_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Fast multilingual writing and summarization fallback.',
    bestFor: ['chat', 'documents', 'studio'],
  },
  {
    id: 'nvidia/meta/llama-3.3-70b-instruct',
    provider: 'NVIDIA NIM (Free Credits)',
    label: 'NVIDIA Llama 3.3 70B',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Add NVIDIA_API_KEY in Settings > Secrets to activate.',
    configured: hasEnv('NVIDIA_API_KEY'),
    envKeyHint: 'NVIDIA_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 14,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('NVIDIA_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'High-throughput NVIDIA NIM inference route.',
    bestFor: ['coding', 'chat'],
  },
  {
    id: 'mistral/mistral-small-latest',
    provider: 'Mistral (Free Experiment Tier)',
    label: 'Mistral Small',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Add MISTRAL_API_KEY in Settings > Secrets to activate.',
    configured: hasEnv('MISTRAL_API_KEY'),
    envKeyHint: 'MISTRAL_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 15,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '32K tokens',
    health: hasEnv('MISTRAL_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Fast structured writing, slides, and code fallback.',
    bestFor: ['chat', 'slides', 'studio', 'coding'],
  },
  {
    id: 'cohere/command-r-plus',
    provider: 'Cohere (Trial Tier)',
    label: 'Command R+',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Add COHERE_API_KEY in Settings > Secrets to activate.',
    configured: hasEnv('COHERE_API_KEY'),
    envKeyHint: 'COHERE_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 16,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('COHERE_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Strong document synthesis and long-context answers.',
    bestFor: ['documents', 'research', 'chat'],
  },
  {
    id: 'deepseek/deepseek-chat',
    provider: 'DeepSeek',
    label: 'DeepSeek V3',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Add DEEPSEEK_API_KEY in Settings > Secrets to activate.',
    configured: hasEnv('DEEPSEEK_API_KEY'),
    envKeyHint: 'DEEPSEEK_API_KEY',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 17,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '64K tokens',
    health: hasEnv('DEEPSEEK_API_KEY') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Capable coding and reasoning fallback.',
    bestFor: ['coding', 'chat'],
  },
  {
    id: 'github/gpt-4o-mini',
    provider: 'GitHub Models (Free Tier)',
    label: 'GPT-4o mini (GitHub)',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Add GITHUB_MODELS_TOKEN in Settings > Secrets to activate.',
    configured: hasEnv('GITHUB_MODELS_TOKEN'),
    envKeyHint: 'GITHUB_MODELS_TOKEN',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 18,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '128K tokens',
    health: hasEnv('GITHUB_MODELS_TOKEN') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Free GitHub account model endpoint.',
    bestFor: ['coding', 'chat'],
  },
  {
    id: 'cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    provider: 'Cloudflare Workers AI',
    label: 'Cloudflare Llama 3.3 70B',
    costTier: 'free',
    enabledByPolicy: true,
    policyNote: 'Add CLOUDFLARE_API_TOKEN & CLOUDFLARE_ACCOUNT_ID to activate.',
    configured: hasEnv('CLOUDFLARE_API_TOKEN') && hasEnv('CLOUDFLARE_ACCOUNT_ID'),
    envKeyHint: 'CLOUDFLARE_API_TOKEN',
    endpointType: 'openai_compatible',
    modality: 'chat',
    failoverOrder: 19,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: '64K tokens',
    health: hasEnv('CLOUDFLARE_API_TOKEN') && hasEnv('CLOUDFLARE_ACCOUNT_ID') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Daily free neuron quota on Cloudflare Workers AI.',
    bestFor: ['chat', 'coding'],
  },

  // ---- Optional Local / Custom Providers ----
  {
    id: 'local-ollama',
    provider: 'Local Open-Source',
    label: 'Local Ollama Adapter',
    costTier: 'local',
    enabledByPolicy: true,
    policyNote: 'Optional self-hosted adapter. Add OLLAMA_BASE_URL to connect.',
    configured: hasEnv('OLLAMA_BASE_URL'),
    envKeyHint: 'OLLAMA_BASE_URL',
    endpointType: 'optional_adapter',
    modality: 'chat',
    failoverOrder: 11,
    capabilities: { text: true, vision: false, audio: false, tools: false, streaming: true, grounding: false },
    contextWindow: 'Host dependent',
    health: hasEnv('OLLAMA_BASE_URL') ? 'healthy' : 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Does not require a laptop GPU or always-on host for core cloud usage.',
  },
  {
    id: 'samosa-ai',
    provider: 'Samosa AI',
    label: 'Samosa AI (Optional)',
    costTier: 'free',
    enabledByPolicy: false,
    policyNote: 'No official endpoint configured; add SAMOSA_API_BASE_URL & SAMOSA_API_KEY once verified.',
    configured: hasEnv('SAMOSA_API_BASE_URL') && hasEnv('SAMOSA_API_KEY'),
    envKeyHint: 'SAMOSA_API_BASE_URL',
    endpointType: 'optional_adapter',
    modality: 'chat',
    capabilities: { text: false, vision: false, audio: false, tools: false, streaming: false, grounding: false },
    contextWindow: 'Unverified',
    health: 'unconfigured',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Treated as one optional provider, never mandatory.',
  },

  // ---- Paid Models (Strictly Blocked by Standing Cost Rule) ----
  {
    id: 'gemini-4-neon',
    provider: 'Google Gemini',
    label: 'Gemini 4 Neon',
    costTier: 'paid',
    enabledByPolicy: false,
    policyNote: 'Disabled by standing cost policy — requires explicit paid-route approval before use.',
    configured: false,
    endpointType: 'official_sdk',
    modality: 'chat',
    capabilities: { text: true, vision: true, audio: false, tools: true, streaming: true, grounding: true },
    contextWindow: 'Extended reasoning',
    health: 'blocked_by_policy',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Never selected silently. Paid routes stay locked off.',
  },
  {
    id: 'gemini-4-carbon',
    provider: 'Google Gemini',
    label: 'Gemini 4 Carbon',
    costTier: 'paid',
    enabledByPolicy: false,
    policyNote: 'Disabled by standing cost policy — requires explicit paid-route approval before use.',
    configured: false,
    endpointType: 'official_sdk',
    modality: 'chat',
    capabilities: { text: true, vision: true, audio: false, tools: true, streaming: true, grounding: true },
    contextWindow: 'Deep reasoning',
    health: 'blocked_by_policy',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Never selected silently. Paid routes stay locked off.',
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    provider: 'Google Gemini',
    label: 'Gemini 3.1 Flash Lite Image',
    costTier: 'paid',
    enabledByPolicy: false,
    policyNote: 'Requires a paid Gemini API key for direct photorealistic image rendering.',
    configured: false,
    endpointType: 'official_sdk',
    modality: 'chat',
    capabilities: { text: false, vision: true, audio: false, tools: false, streaming: false, grounding: false },
    contextWindow: 'Raster image generation',
    health: 'blocked_by_policy',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Studio uses free editable SVG graphics instead until a paid key is approved.',
  },
  {
    id: 'gemini-nano-banana-3',
    provider: 'Google Gemini',
    label: 'Nano Banana 3 (Image Pro)',
    costTier: 'paid',
    enabledByPolicy: false,
    policyNote: 'Requires a paid Gemini API key for high-res raster artwork and poster editing.',
    configured: false,
    endpointType: 'official_sdk',
    modality: 'chat',
    capabilities: { text: false, vision: true, audio: false, tools: false, streaming: false, grounding: false },
    contextWindow: 'High-res image generation',
    health: 'blocked_by_policy',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Never called silently. Paid creative media remains locked off.',
  },
  {
    id: 'gemini-omni-1.2-flash',
    provider: 'Google Gemini',
    label: 'Gemini Omni 1.2 Flash (Video)',
    costTier: 'paid',
    enabledByPolicy: false,
    policyNote: 'Requires a paid Gemini API key for direct MP4 AI video rendering.',
    configured: false,
    endpointType: 'official_sdk',
    modality: 'chat',
    capabilities: { text: false, vision: true, audio: true, tools: false, streaming: false, grounding: false },
    contextWindow: 'Video generation',
    health: 'blocked_by_policy',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Studio builds free animated video storyboards & ready prompts instead.',
  },
  {
    id: 'lyria-4',
    provider: 'Google Gemini',
    label: 'Lyria 4 (Music Generation)',
    costTier: 'paid',
    enabledByPolicy: false,
    policyNote: 'Requires a paid Gemini API key for AI music track generation.',
    configured: false,
    endpointType: 'official_sdk',
    modality: 'tts',
    capabilities: { text: false, vision: false, audio: true, tools: false, streaming: false, grounding: false },
    contextWindow: 'Music generation',
    health: 'blocked_by_policy',
    circuitBreakerState: 'closed',
    consecutiveFailures: 0,
    note: 'Podcast narration uses free TTS; music tracks stay locked off.',
  },
];

const circuitOpenedAt = new Map<string, number>();
const limitCooldownUntil = new Map<string, number>();
const limitCooldownReason = new Map<string, string>();

export function parseCooldownDurationMs(rawError: string): { ms: number; reason: string } {
  const lower = rawError.toLowerCase();
  const hourMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h\b)/);
  if (hourMatch) {
    const hrs = Math.min(24, Math.max(0.1, Number(hourMatch[1])));
    return { ms: Math.min(MAX_COOLDOWN_MS, Math.round(hrs * 3600_000)), reason: `Provider requested ~${hrs}h wait; skipped immediately.` };
  }
  const minMatch = lower.match(/retry[^\d]{0,18}(\d+)\s*(?:minutes?|mins?|m\b)|(\d+)\s*(?:minutes?|mins?)\b/);
  if (minMatch) {
    const mins = Math.min(240, Math.max(1, Number(minMatch[1] || minMatch[2])));
    return { ms: Math.min(MAX_COOLDOWN_MS, mins * 60_000), reason: `Rate limit window ~${mins}m; switched automatically.` };
  }
  const secMatch = lower.match(/retry[^\d]{0,18}(\d+)\s*(?:seconds?|secs?|s\b)/);
  if (secMatch) {
    const secs = Math.min(3600, Math.max(15, Number(secMatch[1])));
    return { ms: secs * 1000, reason: `Retry-after ${secs}s; switched automatically.` };
  }
  if (lower.includes('per day') || lower.includes('daily') || lower.includes('rpd')) {
    return { ms: 5 * 3600_000, reason: 'Daily quota reached (5h cooldown); skipped to next free model.' };
  }
  return { ms: LIMIT_COOLDOWN_MS, reason: 'Rate limit reached; switched to next best free model.' };
}

function refreshDynamicState(entry: ModelCapabilityEntry): void {
  if (entry.costTier === 'paid') {
    entry.health = 'blocked_by_policy';
    entry.configured = false;
    return;
  }
  if (entry.endpointType === 'official_sdk') {
    entry.configured = hasGeminiKey();
  } else if (entry.id.startsWith('cloudflare/')) {
    entry.configured = hasEnv('CLOUDFLARE_API_TOKEN') && hasEnv('CLOUDFLARE_ACCOUNT_ID');
  } else if (entry.envKeyHint) {
    entry.configured = hasEnv(entry.envKeyHint);
  }
  if (!entry.configured) {
    entry.health = 'unconfigured';
    return;
  }
  const cooldown = limitCooldownUntil.get(entry.id) ?? 0;
  if (cooldown > Date.now()) {
    entry.health = 'limit_reached';
    entry.limitExhaustedUntil = new Date(cooldown).toISOString();
    entry.cooldownReason = limitCooldownReason.get(entry.id);
    return;
  }
  entry.limitExhaustedUntil = undefined;
  entry.cooldownReason = undefined;
  if (entry.circuitBreakerState === 'open') {
    const opened = circuitOpenedAt.get(entry.id) ?? 0;
    if (Date.now() - opened > CIRCUIT_BREAKER_COOLDOWN_MS) {
      entry.circuitBreakerState = 'half_open';
      entry.health = 'degraded';
    }
  } else if (entry.health === 'limit_reached' || entry.health === 'unconfigured') {
    entry.health = 'healthy';
  }
}

export function listModels(): ModelCapabilityEntry[] {
  return modelRegistry.map((entry) => {
    refreshDynamicState(entry);
    return { ...entry, capabilities: { ...entry.capabilities } };
  });
}

export function resetModelCooldown(modelId: string): ModelCapabilityEntry | null {
  const entry = modelRegistry.find((m) => m.id === modelId);
  if (!entry) return null;
  limitCooldownUntil.delete(modelId);
  limitCooldownReason.delete(modelId);
  circuitOpenedAt.delete(modelId);
  entry.consecutiveFailures = 0;
  entry.circuitBreakerState = 'closed';
  entry.health = 'healthy';
  entry.limitExhaustedUntil = undefined;
  entry.cooldownReason = undefined;
  refreshDynamicState(entry);
  return { ...entry, capabilities: { ...entry.capabilities } };
}

export function getTaskRoutingMatrix(): TaskRoutingEntry[] {
  const all = listModels();
  const byId = new Map(all.map((m) => [m.id, m]));
  return (Object.keys(TASK_ROUTING_PRIORITY) as TaskCategory[]).map((category) => {
    const ordered = TASK_ROUTING_PRIORITY[category]
      .filter((id) => {
        const m = byId.get(id);
        return m && m.costTier !== 'paid' && m.enabledByPolicy && m.configured;
      });
    const fallbackChain = ordered.length > 0 ? ordered : TASK_ROUTING_PRIORITY[category].slice(0, 3);
    const meta = TASK_ROUTING_LABELS[category];
    return {
      category,
      label: meta.label,
      primaryModelId: fallbackChain[0],
      fallbackChain,
      reason: meta.reason,
    };
  });
}

function recordSuccess(modelId: string, latencyMs: number): void {
  const entry = modelRegistry.find((m) => m.id === modelId);
  if (!entry) return;
  entry.consecutiveFailures = 0;
  entry.circuitBreakerState = 'closed';
  entry.health = 'healthy';
  entry.lastLatencyMs = latencyMs;
  entry.lastCheckedAt = new Date().toISOString();
  entry.limitExhaustedUntil = undefined;
  entry.cooldownReason = undefined;
  circuitOpenedAt.delete(modelId);
  limitCooldownUntil.delete(modelId);
  limitCooldownReason.delete(modelId);
}

function recordFailure(modelId: string, isQuota: boolean, rawError = ''): void {
  const entry = modelRegistry.find((m) => m.id === modelId);
  if (!entry) return;
  entry.lastCheckedAt = new Date().toISOString();
  if (isQuota) {
    const { ms, reason } = parseCooldownDurationMs(rawError);
    const until = Date.now() + ms;
    limitCooldownUntil.set(modelId, until);
    limitCooldownReason.set(modelId, reason);
    entry.limitExhaustedUntil = new Date(until).toISOString();
    entry.cooldownReason = reason;
    entry.health = 'limit_reached';
    return;
  }
  entry.consecutiveFailures += 1;
  if (entry.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
    entry.circuitBreakerState = 'open';
    entry.health = 'unavailable';
    circuitOpenedAt.set(modelId, Date.now());
  } else {
    entry.health = 'degraded';
  }
}

export function getFailoverChain(params: {
  requestedModelId?: string;
  taskCategory?: TaskCategory;
  preferFast?: boolean;
  requiresGrounding?: boolean;
  requiresJson?: boolean;
  requiresVision?: boolean;
}): ModelCapabilityEntry[] {
  const all = listModels();
  const candidates = all.filter((m) => {
    if (m.modality !== 'chat' || m.costTier === 'paid' || !m.enabledByPolicy || !m.configured) return false;
    if (params.requiresGrounding && !m.capabilities.grounding) return false;
    if (params.requiresVision && !m.capabilities.vision) return false;
    if (params.requiresJson && m.endpointType !== 'official_sdk') return false;
    const cooldown = limitCooldownUntil.get(m.id) ?? 0;
    if (cooldown > Date.now()) return false;
    if (m.circuitBreakerState === 'open') return false;
    return true;
  });

  const priorityList = params.taskCategory ? TASK_ROUTING_PRIORITY[params.taskCategory] : undefined;
  if (priorityList && priorityList.length > 0) {
    const rank = new Map(priorityList.map((id, idx) => [id, idx]));
    candidates.sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99));
  } else {
    candidates.sort((a, b) => (a.failoverOrder ?? 99) - (b.failoverOrder ?? 99));
  }

  const explicitRequestedId =
    params.requestedModelId && params.requestedModelId.trim() !== '' && params.requestedModelId.trim() !== 'auto'
      ? params.requestedModelId.trim()
      : undefined;

  const preferredId = explicitRequestedId
    ? explicitRequestedId
    : params.preferFast && (!params.taskCategory || params.taskCategory === 'chat')
      ? 'gemini-3.5-flash-lite'
      : priorityList?.[0] || 'gemini-helium';

  if (preferredId) {
    const preferredIdx = candidates.findIndex((c) => c.id === preferredId);
    if (preferredIdx > 0) {
      const [picked] = candidates.splice(preferredIdx, 1);
      candidates.unshift(picked);
    }
  }
  return candidates;
}

function resolveThinkingLevelForModel(
  modelId: string,
  requested?: 'minimal' | 'low' | 'medium' | 'high'
): 'minimal' | 'low' | 'medium' | 'high' | undefined {
  if (!requested) return undefined;
  // Per Gemini Interactions API guide, omit thinking_level for default fast/low latency
  // so models use their native fast path (avoids empty minimal streams on gemini-helium
  // and avoids 400 errors on gemini-4-* which do not accept 'minimal').
  if (requested === 'minimal' || requested === 'low') {
    return undefined;
  }
  if (modelId === 'gemini-3.5-flash-lite' && requested === 'medium') {
    return 'low';
  }
  return requested;
}

function describeModelSkipReason(modelId: string): string {
  const entry = modelRegistry.find((m) => m.id === modelId);
  if (!entry) return 'model not in active chain';
  refreshDynamicState(entry);
  if (entry.costTier === 'paid' || !entry.enabledByPolicy) return 'blocked by free-only cost policy';
  if (!entry.configured) return 'provider API key not configured';
  if (entry.health === 'limit_reached') return entry.cooldownReason || 'rate limit cooldown active';
  if (entry.circuitBreakerState === 'open') return 'temporary circuit breaker cooldown';
  return 'capability mismatch for this request';
}

export function classifyUpstreamError(err: unknown): { message: string; status: number; isQuota: boolean; isRetryable: boolean; raw: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const clean = redactSecrets(raw);
  const lower = clean.toLowerCase();

  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403') || lower.includes('not configured')) {
    return {
      message: 'The server AI credential is missing or invalid. Please check Settings > Secrets.',
      status: 503,
      isQuota: false,
      isRetryable: false,
      raw: clean,
    };
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit') || lower.includes('limit reached')) {
    const { reason } = parseCooldownDurationMs(clean);
    return {
      message: reason,
      status: 429,
      isQuota: true,
      isRetryable: true,
      raw: clean,
    };
  }
  if (lower.includes('timeout') || lower.includes('aborted')) {
    return {
      message: 'The AI request timed out or was cancelled.',
      status: 504,
      isQuota: false,
      isRetryable: true,
      raw: clean,
    };
  }
  return {
    message: clean || 'Upstream model provider error.',
    status: 502,
    isQuota: false,
    isRetryable: true,
    raw: clean,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Model request timeout after ${ms}ms`));
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Request aborted by user.'));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    promise.then(
      (val) => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function inputToPlainMessages(input: unknown, systemInstruction?: string): Array<{ role: 'system' | 'user' | 'assistant'; content: string }> {
  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
    return messages;
  }
  if (Array.isArray(input)) {
    for (const item of input as Array<{ type?: string; text?: string; content?: Array<{ type?: string; text?: string }> }>) {
      if (item.type === 'user_input') {
        const text = (item.content ?? []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n');
        if (text) messages.push({ role: 'user', content: text });
      } else if (item.type === 'model_output') {
        const text = (item.content ?? []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n');
        if (text) messages.push({ role: 'assistant', content: text });
      } else if (item.type === 'text' && item.text) {
        messages.push({ role: 'user', content: item.text });
      }
    }
  }
  return messages;
}

async function callOpenAiCompatible(
  modelId: string,
  messages: Array<{ role: string; content: string }>,
  signal?: AbortSignal
): Promise<string> {
  const spec = EXTERNAL_SPECS[modelId];
  if (!spec) throw new Error(`No adapter spec for ${modelId}`);
  const apiKey = process.env[spec.apiKeyEnv]?.trim();
  if (!apiKey) throw new Error(`${spec.apiKeyEnv} is not configured.`);

  const res = await withTimeout(
    fetch(`${spec.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(spec.extraHeaders || {}),
      },
      body: JSON.stringify({
        model: spec.remoteModel,
        messages,
      }),
      signal,
    }),
    REQUEST_TIMEOUT_MS,
    signal
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`${res.status} ${errText.slice(0, 200)}`);
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content?.trim() || '';
}

export async function runInteraction(params: {
  modelId?: string;
  taskCategory?: TaskCategory;
  preferFast?: boolean;
  input: unknown;
  systemInstruction?: string;
  tools?: unknown[];
  responseFormat?: Record<string, unknown>;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}) {
  const requiresGrounding = Boolean(params.tools && params.tools.length > 0);
  const requiresJson = Boolean(params.responseFormat);
  const requiresVision = Array.isArray(params.input) && (params.input as Array<{ type?: string }>).some((i) => i.type === 'image' || i.type === 'document');

  const chain = getFailoverChain({
    requestedModelId: params.modelId,
    taskCategory: params.taskCategory,
    preferFast: params.preferFast,
    requiresGrounding,
    requiresJson,
    requiresVision,
  });

  if (chain.length === 0) {
    throw new Error('No free-tier AI models are currently configured and available.');
  }

  const requestedId = params.modelId?.trim();
  const attemptedErrors: string[] = [];

  for (let i = 0; i < chain.length; i += 1) {
    const candidate = chain[i];
    const start = Date.now();
    try {
      if (candidate.endpointType === 'official_sdk') {
        const client = getGeminiClient();
        const payload: Record<string, unknown> = {
          model: candidate.id,
          input: params.input,
          store: false,
        };
        if (params.systemInstruction) payload.system_instruction = params.systemInstruction;
        if (params.tools && params.tools.length > 0) payload.tools = params.tools;
        if (params.responseFormat) payload.response_format = params.responseFormat;
        const level = resolveThinkingLevelForModel(candidate.id, params.thinkingLevel);
        if (level) {
          payload.generation_config = { thinking_level: level };
        }
        const interaction = await withTimeout(
          client.interactions.create(payload as Parameters<typeof client.interactions.create>[0]),
          REQUEST_TIMEOUT_MS,
          params.signal
        );
        recordSuccess(candidate.id, Date.now() - start);
        const explicitReq = requestedId && requestedId !== 'auto' ? requestedId : undefined;
        const switchedFrom = i > 0 ? chain[0].id : explicitReq && explicitReq !== candidate.id ? explicitReq : undefined;
        const routeReason = switchedFrom
          ? `Automatically switched from ${switchedFrom} to ${candidate.label} (${attemptedErrors[0] || 'limit/policy failover'}).`
          : `Selected ${candidate.label} (free-tier policy compliant).`;
        return {
          interaction: interaction as { id?: string; output_text?: string; steps?: Array<Record<string, unknown>> },
          modelUsed: candidate.id,
          switchedFrom,
          routeReason,
        };
      } else if (candidate.endpointType === 'openai_compatible') {
        const text = await callOpenAiCompatible(
          candidate.id,
          inputToPlainMessages(params.input, params.systemInstruction),
          params.signal
        );
        recordSuccess(candidate.id, Date.now() - start);
        const explicitReq = requestedId && requestedId !== 'auto' ? requestedId : undefined;
        const switchedFrom = i > 0 ? chain[0].id : explicitReq && explicitReq !== candidate.id ? explicitReq : undefined;
        const routeReason = switchedFrom
          ? `Automatically switched from ${switchedFrom} to ${candidate.label} (${attemptedErrors[0] || 'limit/policy failover'}).`
          : `Selected ${candidate.label} (free-tier external provider).`;
        return {
          interaction: { output_text: text, steps: [] },
          modelUsed: candidate.id,
          switchedFrom,
          routeReason,
        };
      }
    } catch (err) {
      if (params.signal?.aborted) throw err;
      const classified = classifyUpstreamError(err);
      recordFailure(candidate.id, classified.isQuota, classified.raw);
      attemptedErrors.push(`${candidate.id}: ${classified.isQuota ? 'limit reached' : classified.message.slice(0, 80)}`);
      // Continue automatically to next healthy free model in the failover chain!
    }
  }

  throw new Error(`All available free models were unavailable or hit their limits (${attemptedErrors.join(' | ')}). Paid providers remain locked off.`);
}

export async function runStreamingInteraction(params: {
  modelId?: string;
  taskCategory?: TaskCategory;
  preferFast?: boolean;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  input: unknown;
  systemInstruction?: string;
  tools?: unknown[];
  signal?: AbortSignal;
  onTextDelta: (text: string) => void;
  onModelSwitch?: (info: { from: string; to: string; reason: string }) => void;
}) {
  const chain = getFailoverChain({
    requestedModelId: params.modelId,
    taskCategory: params.taskCategory,
    preferFast: params.preferFast,
    requiresGrounding: Boolean(params.tools && params.tools.length > 0),
  });

  if (chain.length === 0) {
    throw new Error('No free-tier AI models are currently configured and available.');
  }

  const requestedId = params.modelId?.trim();
  const explicitRequestedId = requestedId && requestedId !== 'auto' ? requestedId : undefined;
  const attemptedErrors: string[] = [];

  for (let i = 0; i < chain.length; i += 1) {
    const candidate = chain[i];
    const start = Date.now();
    let streamedAny = false;

    if (i > 0) {
      params.onModelSwitch?.({
        from: chain[i - 1].id,
        to: candidate.id,
        reason: attemptedErrors[attemptedErrors.length - 1] || 'limit reached',
      });
    } else if (explicitRequestedId && explicitRequestedId !== candidate.id) {
      params.onModelSwitch?.({
        from: explicitRequestedId,
        to: candidate.id,
        reason: describeModelSkipReason(explicitRequestedId),
      });
    }

    try {
      if (candidate.endpointType === 'official_sdk') {
        const client = getGeminiClient();
        const payload: Record<string, unknown> = {
          model: candidate.id,
          input: params.input,
          store: false,
          stream: true,
        };
        if (params.systemInstruction) payload.system_instruction = params.systemInstruction;
        if (params.tools && params.tools.length > 0) payload.tools = params.tools;
        const level = resolveThinkingLevelForModel(candidate.id, params.thinkingLevel);
        if (level) {
          payload.generation_config = { thinking_level: level };
        }

        const stream = await withTimeout(
          client.interactions.create(payload as Parameters<typeof client.interactions.create>[0]),
          REQUEST_TIMEOUT_MS,
          params.signal
        );
        let fullText = '';
        const collectedSteps: Array<Record<string, unknown>> = [];

        for await (const event of stream as AsyncIterable<Record<string, unknown>>) {
          if (params.signal?.aborted) break;
          if (event.event_type === 'step.delta') {
            const delta = event.delta as { type?: string; text?: string } | undefined;
            if (delta?.type === 'text' && delta.text) {
              streamedAny = true;
              fullText += delta.text;
              params.onTextDelta(delta.text);
            }
          } else if (event.event_type === 'step.stop' && event.step) {
            collectedSteps.push(event.step as Record<string, unknown>);
          } else if (event.event_type === 'interaction.completed' && !fullText) {
            const completed = event.interaction as { output_text?: string } | undefined;
            const fallbackText = completed?.output_text?.trim();
            if (fallbackText) {
              streamedAny = true;
              fullText += fallbackText;
              params.onTextDelta(fallbackText);
            }
          }
        }
        if (!params.signal?.aborted && !fullText.trim()) {
          throw new Error(`${candidate.label} returned no response text.`);
        }
        recordSuccess(candidate.id, Date.now() - start);
        const switchedFrom = i > 0 ? chain[0].id : explicitRequestedId && explicitRequestedId !== candidate.id ? explicitRequestedId : undefined;
        return {
          fullText,
          steps: collectedSteps,
          modelUsed: candidate.id,
          switchedFrom,
          routeReason: switchedFrom
            ? `Switched from ${switchedFrom} to ${candidate.label} during failover.`
            : `Completed on ${candidate.label}.`,
        };
      } else if (candidate.endpointType === 'openai_compatible') {
        const text = await callOpenAiCompatible(
          candidate.id,
          inputToPlainMessages(params.input, params.systemInstruction),
          params.signal
        );
        if (!params.signal?.aborted && !text.trim()) {
          throw new Error(`${candidate.label} returned an empty response.`);
        }
        if (text) {
          streamedAny = true;
          params.onTextDelta(text);
        }
        recordSuccess(candidate.id, Date.now() - start);
        const switchedFrom = i > 0 ? chain[0].id : explicitRequestedId && explicitRequestedId !== candidate.id ? explicitRequestedId : undefined;
        return {
          fullText: text,
          steps: [],
          modelUsed: candidate.id,
          switchedFrom,
          routeReason: switchedFrom
            ? `Switched from ${switchedFrom} to ${candidate.label} (external free fallback).`
            : `Completed on ${candidate.label}.`,
        };
      }
    } catch (err) {
      if (params.signal?.aborted) throw err;
      const classified = classifyUpstreamError(err);
      recordFailure(candidate.id, classified.isQuota, classified.raw);
      attemptedErrors.push(`${candidate.id} (${classified.isQuota ? 'limit reached' : 'error'})`);
      if (streamedAny) {
        // Mid-stream interruption failover continuation!
        params.onTextDelta(`\n\n*[Switched model from ${candidate.label} after hitting a limit — continuing below]*\n\n`);
      }
    }
  }

  throw new Error(`All configured free models exhausted (${attemptedErrors.join(' -> ')}). Paid providers remain locked off.`);
}

export async function transcribeAudioBuffer(audioBuffer: Buffer, mimeType: string): Promise<{ text: string; modelUsed: string }> {
  const audioAi = getAudioAiClient();
  const normalizedMime = mimeType.startsWith('audio/') ? mimeType.split(';')[0] : 'audio/webm';
  const start = Date.now();
  const interaction = await withTimeout(
    audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: audioBuffer.toString('base64'),
          mime_type: normalizedMime,
        },
        {
          type: 'text',
          text: 'Transcribe this audio accurately with proper punctuation and paragraph breaks. Do not add commentary.',
        },
      ],
      store: false,
    }),
    REQUEST_TIMEOUT_MS
  );
  recordSuccess('gemini-3.5-transcribe', Date.now() - start);
  return {
    text: (interaction.output_text || '').trim(),
    modelUsed: 'gemini-3.5-transcribe',
  };
}

export async function synthesizeSpeechAudio(
  text: string
): Promise<{ buffer: Buffer; mimeType: string; modelUsed: string }> {
  const audioAi = getAudioAiClient();
  const safeText = text.replace(/[#*_`>]/g, '').trim().slice(0, 3200);
  if (!safeText) throw new Error('No narration text provided for speech synthesis.');
  const start = Date.now();
  const interaction = (await withTimeout(
    audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: safeText,
      response_format: { type: 'audio' } as unknown as Record<string, unknown>,
      store: false,
    } as Parameters<typeof audioAi.interactions.create>[0]),
    REQUEST_TIMEOUT_MS
  )) as unknown as {
    output?: { data?: string; mime_type?: string };
    steps?: Array<{ content?: Array<{ type?: string; data?: string; mime_type?: string }> }>;
  };

  let base64 = interaction?.output?.data;
  let mimeType = interaction?.output?.mime_type || 'audio/wav';
  if (!base64 && Array.isArray(interaction?.steps)) {
    for (const step of interaction.steps) {
      for (const part of step.content || []) {
        if (part.type === 'audio' && part.data) {
          base64 = part.data;
          if (part.mime_type) mimeType = part.mime_type;
          break;
        }
      }
      if (base64) break;
    }
  }
  if (!base64) {
    throw new Error('Speech model returned no audio bytes for this script.');
  }
  recordSuccess('gemini-3.8-flash-lite-tts', Date.now() - start);
  return {
    buffer: Buffer.from(base64, 'base64'),
    mimeType,
    modelUsed: 'gemini-3.8-flash-lite-tts',
  };
}

export async function checkModelHealth(modelId: string): Promise<ModelCapabilityEntry> {
  const entry = modelRegistry.find((m) => m.id === modelId);
  if (!entry) throw new Error(`Model ${modelId} is not in the registry.`);
  refreshDynamicState(entry);
  if (!entry.enabledByPolicy || !entry.configured) {
    return { ...entry, lastCheckedAt: new Date().toISOString() };
  }
  const start = Date.now();
  try {
    if (entry.modality === 'chat') {
      if (entry.endpointType === 'official_sdk') {
        const client = getGeminiClient();
        const healthPayload: Record<string, unknown> = {
          model: entry.id,
          input: 'Reply with OK.',
          store: false,
        };
        const healthLevel = resolveThinkingLevelForModel(entry.id, 'minimal');
        if (healthLevel) {
          healthPayload.generation_config = { thinking_level: healthLevel };
        }
        await withTimeout(
          client.interactions.create(healthPayload as Parameters<typeof client.interactions.create>[0]),
          15_000
        );
      } else if (entry.endpointType === 'openai_compatible') {
        await callOpenAiCompatible(entry.id, [{ role: 'user', content: 'Reply with OK.' }]);
      }
      recordSuccess(entry.id, Date.now() - start);
    } else {
      entry.lastCheckedAt = new Date().toISOString();
      entry.health = hasGeminiKey() ? 'healthy' : 'unconfigured';
    }
  } catch (err) {
    const classified = classifyUpstreamError(err);
    recordFailure(entry.id, classified.isQuota, classified.raw);
  }
  return { ...entry, capabilities: { ...entry.capabilities } };
}

export async function simulateFailoverTest(primaryModelId = 'gemini-helium'): Promise<{
  simulatedLimitModel: string;
  switchedToModel: string;
  reply: string;
  routeReason: string;
  chainEvaluated: string[];
}> {
  const tempUntil = Date.now() + 30_000;
  const previous = limitCooldownUntil.get(primaryModelId);
  limitCooldownUntil.set(primaryModelId, tempUntil);
  try {
    const chain = getFailoverChain({ requestedModelId: primaryModelId });
    const next = chain[0];
    if (!next) {
      throw new Error('No secondary free model is available to fail over to.');
    }
    const res = await runInteraction({
      modelId: primaryModelId,
      preferFast: true,
      thinkingLevel: 'minimal',
      input: 'Confirm in one short sentence that automatic failover routing succeeded.',
    });
    return {
      simulatedLimitModel: primaryModelId,
      switchedToModel: res.modelUsed,
      reply: (res.interaction.output_text || '').trim(),
      routeReason: `Simulated limit reached on ${primaryModelId}; router skipped it and continued on ${res.modelUsed}.`,
      chainEvaluated: chain.map((c) => c.id),
    };
  } finally {
    if (previous) limitCooldownUntil.set(primaryModelId, previous);
    else limitCooldownUntil.delete(primaryModelId);
    const entry = modelRegistry.find((m) => m.id === primaryModelId);
    if (entry) refreshDynamicState(entry);
  }
}
