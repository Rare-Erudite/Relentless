import crypto from 'node:crypto';
import type { SpeechCorrection, SpeechLearningContext, SpeechProfile } from '../src/types.ts';
import { loadStore, persistStore } from './store.ts';

const MAX_VOCAB = 120;
const MAX_CORRECTIONS = 160;
const MAX_PHRASE_LEN = 120;

function sanitizePromptLine(value: string, maxLen = 180): string {
  return value.replace(/[\r\n\t\x00-\x1F]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, maxLen);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePhrase(raw: string): string {
  return sanitizePromptLine(raw, MAX_PHRASE_LEN);
}

function createEmptyProfile(ownerId: string): SpeechProfile {
  return {
    ownerId,
    accentOrStyle: '',
    styleNotes: '',
    customVocabulary: [],
    corrections: [],
    stats: {
      totalTranscriptions: 0,
      totalCorrections: 0,
      autoReplacementsApplied: 0,
    },
    updatedAt: new Date().toISOString(),
  };
}

export function getSpeechProfile(ownerId: string): SpeechProfile {
  const store = loadStore();
  if (!store.speechProfiles) store.speechProfiles = {};
  if (!store.speechProfiles[ownerId]) {
    store.speechProfiles[ownerId] = createEmptyProfile(ownerId);
    persistStore();
  }
  return store.speechProfiles[ownerId];
}

export function updateSpeechProfileSettings(
  ownerId: string,
  patch: {
    accentOrStyle?: string;
    styleNotes?: string;
    customVocabulary?: string[];
  }
): SpeechProfile {
  const profile = getSpeechProfile(ownerId);
  if (typeof patch.accentOrStyle === 'string') {
    profile.accentOrStyle = sanitizePromptLine(patch.accentOrStyle, 220);
  }
  if (typeof patch.styleNotes === 'string') {
    profile.styleNotes = sanitizePromptLine(patch.styleNotes, 400);
  }
  if (Array.isArray(patch.customVocabulary)) {
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const item of patch.customVocabulary) {
      const term = sanitizePromptLine(String(item || ''), 64);
      if (!term) continue;
      const key = term.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push(term);
      if (cleaned.length >= MAX_VOCAB) break;
    }
    profile.customVocabulary = cleaned;
  }
  profile.updatedAt = new Date().toISOString();
  persistStore();
  return profile;
}

export function addVocabularyTerm(ownerId: string, term: string): SpeechProfile {
  const clean = sanitizePromptLine(term, 64);
  if (!clean) return getSpeechProfile(ownerId);
  const profile = getSpeechProfile(ownerId);
  if (!profile.customVocabulary.some((v) => v.toLowerCase() === clean.toLowerCase())) {
    profile.customVocabulary.unshift(clean);
    if (profile.customVocabulary.length > MAX_VOCAB) {
      profile.customVocabulary.length = MAX_VOCAB;
    }
    profile.updatedAt = new Date().toISOString();
    persistStore();
  }
  return profile;
}

export function recordExplicitCorrection(
  ownerId: string,
  fromPhrase: string,
  toPhrase: string,
  context: SpeechLearningContext = 'manual'
): { profile: SpeechProfile; added: SpeechCorrection | null } {
  const fromClean = normalizePhrase(fromPhrase);
  const toClean = normalizePhrase(toPhrase);
  const profile = getSpeechProfile(ownerId);

  if (!fromClean || !toClean || fromClean === toClean) {
    return { profile, added: null };
  }

  const now = new Date().toISOString();
  const existing = profile.corrections.find(
    (c) => c.fromPhrase.toLowerCase() === fromClean.toLowerCase()
  );

  let saved: SpeechCorrection;
  if (existing) {
    existing.toPhrase = toClean;
    existing.count += 1;
    existing.context = context;
    existing.lastAppliedAt = now;
    saved = existing;
  } else {
    saved = {
      id: `spc-${crypto.randomUUID().slice(0, 8)}`,
      fromPhrase: fromClean,
      toPhrase: toClean,
      context,
      count: 1,
      createdAt: now,
    };
    profile.corrections.unshift(saved);
    if (profile.corrections.length > MAX_CORRECTIONS) {
      profile.corrections.sort((a, b) => b.count - a.count || b.createdAt.localeCompare(a.createdAt));
      profile.corrections.length = MAX_CORRECTIONS;
    }
  }

  // Also memorize significant destination words/names into customVocabulary
  for (const token of toClean.split(/\s+/)) {
    const stripped = token.replace(/^[^\w]+|[^\w]+$/g, '');
    if (stripped.length >= 2 && (/[A-Z]/.test(stripped) || stripped.length >= 7)) {
      if (!profile.customVocabulary.some((v) => v.toLowerCase() === stripped.toLowerCase())) {
        profile.customVocabulary.unshift(stripped);
      }
    }
  }
  if (profile.customVocabulary.length > MAX_VOCAB) {
    profile.customVocabulary.length = MAX_VOCAB;
  }

  profile.stats.totalCorrections += 1;
  profile.updatedAt = now;
  persistStore();
  return { profile, added: saved };
}

export function deleteSpeechCorrection(ownerId: string, correctionId: string): SpeechProfile {
  const profile = getSpeechProfile(ownerId);
  profile.corrections = profile.corrections.filter((c) => c.id !== correctionId);
  profile.updatedAt = new Date().toISOString();
  persistStore();
  return profile;
}

export function resetSpeechProfile(ownerId: string): SpeechProfile {
  const store = loadStore();
  if (!store.speechProfiles) store.speechProfiles = {};
  const fresh = createEmptyProfile(ownerId);
  store.speechProfiles[ownerId] = fresh;
  persistStore();
  return fresh;
}

/**
 * Computes concise word/phrase correction pairs between an original transcript
 * and the user's edited version without storing giant paragraphs.
 */
export function extractCorrectionPairs(
  rawText: string,
  correctedText: string
): Array<{ fromPhrase: string; toPhrase: string }> {
  const origTokens = rawText.trim().split(/\s+/).filter(Boolean);
  const nextTokens = correctedText.trim().split(/\s+/).filter(Boolean);
  if (origTokens.length === 0 || nextTokens.length === 0) return [];
  if (origTokens.join(' ') === nextTokens.join(' ')) return [];

  // Trim shared prefix
  let start = 0;
  while (
    start < origTokens.length &&
    start < nextTokens.length &&
    origTokens[start] === nextTokens[start]
  ) {
    start += 1;
  }
  // Trim shared suffix
  let origEnd = origTokens.length - 1;
  let nextEnd = nextTokens.length - 1;
  while (
    origEnd >= start &&
    nextEnd >= start &&
    origTokens[origEnd] === nextTokens[nextEnd]
  ) {
    origEnd -= 1;
    nextEnd -= 1;
  }

  const origMid = origTokens.slice(start, origEnd + 1);
  const nextMid = nextTokens.slice(start, nextEnd + 1);
  if (origMid.length === 0 || nextMid.length === 0) return [];

  // Short focused edit: store directly as a phrase correction
  if (origMid.length <= 6 && nextMid.length <= 6) {
    const fromPhrase = origMid.join(' ').replace(/^[,.;:!?]+|[,.;:!?]+$/g, '').trim();
    const toPhrase = nextMid.join(' ').replace(/^[,.;:!?]+|[,.;:!?]+$/g, '').trim();
    if (fromPhrase && toPhrase && fromPhrase !== toPhrase) {
      return [{ fromPhrase, toPhrase }];
    }
    return [];
  }

  // Longer document edit: align equal-length or nearby mismatched word spans
  const pairs: Array<{ fromPhrase: string; toPhrase: string }> = [];
  const maxPairs = 12;
  let i = 0;
  let j = 0;
  while (i < origMid.length && j < nextMid.length && pairs.length < maxPairs) {
    if (origMid[i] === nextMid[j]) {
      i += 1;
      j += 1;
      continue;
    }
    // Look ahead up to 4 tokens for resync anchor
    let foundI = -1;
    let foundJ = -1;
    for (let dist = 1; dist <= 4 && foundI === -1; dist += 1) {
      for (let di = 0; di <= dist; di += 1) {
        const dj = dist - di;
        if (i + di < origMid.length && j + dj < nextMid.length && origMid[i + di] === nextMid[j + dj]) {
          foundI = i + di;
          foundJ = j + dj;
          break;
        }
      }
    }
    if (foundI !== -1 && foundJ !== -1) {
      const f = origMid.slice(i, foundI).join(' ').replace(/^[,.;:!?]+|[,.;:!?]+$/g, '').trim();
      const t = nextMid.slice(j, foundJ).join(' ').replace(/^[,.;:!?]+|[,.;:!?]+$/g, '').trim();
      if (f && t && f !== t && f.length <= 60 && t.length <= 60) {
        pairs.push({ fromPhrase: f, toPhrase: t });
      }
      i = foundI;
      j = foundJ;
    } else {
      break;
    }
  }
  return pairs;
}

export function learnFromTranscriptEdit(
  ownerId: string,
  rawText: string,
  correctedText: string,
  context: SpeechLearningContext
): {
  profile: SpeechProfile;
  learnedPairs: Array<{ fromPhrase: string; toPhrase: string }>;
} {
  const pairs = extractCorrectionPairs(rawText, correctedText);
  let profile = getSpeechProfile(ownerId);
  for (const pair of pairs) {
    profile = recordExplicitCorrection(ownerId, pair.fromPhrase, pair.toPhrase, context).profile;
  }
  return { profile, learnedPairs: pairs };
}

/**
 * Applies the user's learned speech corrections safely using word-boundary escaped regexes.
 * Longer phrases run first to avoid partial shadowing.
 */
export function applyLearnedSpeechCorrections(
  ownerId: string,
  rawText: string,
  options?: { trackTranscription?: boolean }
): {
  text: string;
  rawText: string;
  applied: Array<{ fromPhrase: string; toPhrase: string }>;
} {
  const profile = getSpeechProfile(ownerId);
  let output = rawText;
  const applied: Array<{ fromPhrase: string; toPhrase: string }> = [];

  if (options?.trackTranscription) {
    profile.stats.totalTranscriptions += 1;
  }

  const ordered = [...profile.corrections].sort(
    (a, b) => b.fromPhrase.length - a.fromPhrase.length || b.count - a.count
  );

  const now = new Date().toISOString();
  for (const rule of ordered) {
    if (!rule.fromPhrase || rule.fromPhrase === rule.toPhrase) continue;
    const escaped = escapeRegExp(rule.fromPhrase);
    const pattern = new RegExp(`(^|[^\\w])${escaped}(?=$|[^\\w])`, 'gi');
    let matched = false;
    output = output.replace(pattern, (match, prefix: string) => {
      if (match.slice(prefix.length) === rule.toPhrase) return match;
      matched = true;
      return `${prefix}${rule.toPhrase}`;
    });
    if (matched) {
      rule.lastAppliedAt = now;
      applied.push({ fromPhrase: rule.fromPhrase, toPhrase: rule.toPhrase });
    }
  }

  if (applied.length > 0) {
    profile.stats.autoReplacementsApplied += applied.length;
  }
  if (applied.length > 0 || options?.trackTranscription) {
    profile.updatedAt = now;
    persistStore();
  }

  return { text: output, rawText, applied };
}

/**
 * Builds concise, prompt-safe speaker adaptation guidance for Gemini transcription
 * and Live Voice sessions so the model adapts to how this specific user speaks.
 */
export function buildSpeechPromptContext(ownerId: string): string {
  const profile = getSpeechProfile(ownerId);
  const parts: string[] = [];

  if (profile.accentOrStyle) {
    parts.push(`Speaker accent/style: ${profile.accentOrStyle}.`);
  }
  if (profile.styleNotes) {
    parts.push(`Speech notes: ${profile.styleNotes}.`);
  }
  if (profile.customVocabulary.length > 0) {
    parts.push(
      `Preferred vocabulary, names & spellings: ${profile.customVocabulary.slice(0, 45).join(', ')}.`
    );
  }
  if (profile.corrections.length > 0) {
    const hints = [...profile.corrections]
      .sort((a, b) => b.count - a.count || b.createdAt.localeCompare(a.createdAt))
      .slice(0, 25)
      .map((c) => `"${c.fromPhrase}" -> "${c.toPhrase}"`)
      .join('; ');
    parts.push(`Previously corrected mishearings for this speaker (prefer the right-hand spelling when phonetically similar): ${hints}.`);
  }

  return parts.join('\n');
}
