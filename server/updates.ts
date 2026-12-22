import crypto from 'node:crypto';
import type { UpdateChannel, UpdateStatusInfo } from '../src/types.ts';
import { validateExternalUrl } from './security.ts';

export const APP_VERSION = '1.2.0';
export const BUILD_ID = 'rare-web-20261221-r3';

const BASE_CHANGELOG = [
  {
    version: '1.2.0',
    date: '2026-12-21',
    channel: 'web-stable',
    summary: 'Added multi-model free failover engine (Gemini Helium, Hydrogen, Flash Lite + optional Groq, OpenRouter, Cerebras, SambaNova, Hugging Face, Ollama), real audio transcription in Documents & Chat, Gemini Live two-way Voice Call, custom assistant & user name memory, and versioned Update System pathway.',
  },
  {
    version: '1.1.0',
    date: '2026-12-21',
    channel: 'web-stable',
    summary: 'Renamed app to Rare, replaced bottom bar with responsive collapsible sidebar drawer, and added Settings with Light/Dark themes and Red/Blue/Yellow/Green app colors.',
  },
  {
    version: '1.0.0',
    date: '2026-12-21',
    channel: 'web-stable',
    summary: 'Initial web core: streaming chat, durable task orchestrator, device sandbox with tap markers, documents with PDF export, grounded research, project builder, self-build proposals, and gap matrix.',
  },
];

let lastCheckedAt = new Date().toISOString();

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export async function getUpdateStatus(channel: UpdateChannel, forceRemoteCheck = false): Promise<UpdateStatusInfo> {
  if (forceRemoteCheck) {
    lastCheckedAt = new Date().toISOString();
  }

  const manifestUrl = process.env.UPDATE_MANIFEST_URL?.trim() || '';
  const checksum = crypto
    .createHash('sha256')
    .update(`${APP_VERSION}:${BUILD_ID}:${channel}`)
    .digest('hex');

  let latestVersion = APP_VERSION;
  let updateAvailable = false;
  let statusMessage =
    channel === 'web-beta'
      ? `Running Rare ${APP_VERSION} on the Web Beta channel. No newer staged manifest found.`
      : `Running Rare ${APP_VERSION} (latest Web Stable build).`;

  if (manifestUrl) {
    const check = validateExternalUrl(manifestUrl);
    if (check.ok) {
      try {
        const res = await fetch(check.url.toString(), { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          const data = (await res.json()) as { latestVersion?: string; notes?: string };
          if (typeof data.latestVersion === 'string' && /^\d+\.\d+\.\d+$/.test(data.latestVersion)) {
            latestVersion = data.latestVersion;
            updateAvailable = compareSemver(latestVersion, APP_VERSION) > 0;
            statusMessage = updateAvailable
              ? `Update ${latestVersion} is available on ${channel}. Review changelog before applying.`
              : `Up to date with remote manifest (${latestVersion}).`;
          }
        }
      } catch {
        statusMessage = 'Could not reach configured UPDATE_MANIFEST_URL. Remaining safely on current build.';
      }
    } else {
      statusMessage = 'Configured UPDATE_MANIFEST_URL was rejected by URL safety checks.';
    }
  }

  return {
    appName: 'Rare',
    repositoryName: 'RareSpecials',
    currentVersion: APP_VERSION,
    buildId: BUILD_ID,
    releaseChannel: channel,
    runtimeTarget: 'web',
    updateAvailable,
    latestVersion,
    lastCheckedAt,
    remoteManifestConfigured: Boolean(manifestUrl),
    statusMessage,
    checksumSha256: checksum,
    apkPathwayReady: {
      versionedManifestApi: true,
      channelSwitching: true,
      rollbackNotesRecorded: true,
      nativeApkBinarySigned: false,
      playStorePublished: false,
    },
    changelog: BASE_CHANGELOG,
  };
}
