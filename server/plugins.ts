import crypto from 'node:crypto';
import type { ChatPlannedAction, PluginCatalogItem, PluginCategory } from '../src/types.ts';
import { loadStore, persistStore } from './store.ts';
import { validateExternalUrl } from './security.ts';

// ---------------------------------------------------------------------------
// Encrypted Per-Owner Token Vault
// Uses PLUGIN_ENCRYPTION_KEY when set (survives restarts via AES-256-GCM).
// When unset, holds encrypted tokens strictly in memory (never written to disk).
// ---------------------------------------------------------------------------
const PERSISTENT_KEY = process.env.PLUGIN_ENCRYPTION_KEY?.trim() || '';
const EPHEMERAL_KEY = crypto.randomBytes(32);
const ACTIVE_KEY = PERSISTENT_KEY
  ? crypto.createHash('sha256').update(PERSISTENT_KEY).digest()
  : EPHEMERAL_KEY;

// In-memory map when PLUGIN_ENCRYPTION_KEY is not configured
const ephemeralTokenMap = new Map<string, string>();

function vaultKey(ownerId: string, pluginId: string): string {
  return `${ownerId}::${pluginId}`;
}

function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ACTIVE_KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decryptToken(payload: string): string | null {
  try {
    const [ivHex, tagHex, encHex] = payload.split(':');
    if (!ivHex || !tagHex || !encHex) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', ACTIVE_KEY, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

export function getPluginToken(ownerId: string, pluginId: string): string | null {
  const mem = ephemeralTokenMap.get(vaultKey(ownerId, pluginId));
  if (mem) return decryptToken(mem);
  const store = loadStore();
  const meta = store.pluginMetadata?.[ownerId]?.[pluginId];
  if (meta?.encryptedToken && PERSISTENT_KEY) {
    return decryptToken(meta.encryptedToken);
  }
  return null;
}

export function getPluginExtra(ownerId: string, pluginId: string): Record<string, string> {
  const store = loadStore();
  return store.pluginMetadata?.[ownerId]?.[pluginId]?.extraFields || {};
}

export function setPluginConnection(
  ownerId: string,
  pluginId: string,
  token: string,
  extraFields: Record<string, string> | undefined,
  accountLabel?: string,
  verifiedAt?: string
) {
  const cleanToken = token.trim();
  const last4 = cleanToken.length >= 4 ? cleanToken.slice(-4) : '••••';
  const encrypted = encryptToken(cleanToken);
  ephemeralTokenMap.set(vaultKey(ownerId, pluginId), encrypted);

  const store = loadStore();
  if (!store.pluginMetadata) store.pluginMetadata = {};
  if (!store.pluginMetadata[ownerId]) store.pluginMetadata[ownerId] = {};
  store.pluginMetadata[ownerId][pluginId] = {
    connected: true,
    last4,
    accountLabel: accountLabel || undefined,
    verifiedAt: verifiedAt || undefined,
    extraFields: extraFields || {},
    // Only persist encrypted blob when owner has configured PLUGIN_ENCRYPTION_KEY
    encryptedToken: PERSISTENT_KEY ? encrypted : undefined,
  };
  persistStore();
}

export function disconnectPlugin(ownerId: string, pluginId: string) {
  ephemeralTokenMap.delete(vaultKey(ownerId, pluginId));
  const store = loadStore();
  if (store.pluginMetadata?.[ownerId]?.[pluginId]) {
    delete store.pluginMetadata[ownerId][pluginId];
    persistStore();
  }
}

export function hasPersistentPluginKey(): boolean {
  return Boolean(PERSISTENT_KEY);
}

// ---------------------------------------------------------------------------
// Built-in Plugins Catalog (72 real platforms across 11 categories)
// ---------------------------------------------------------------------------
interface BuiltInPluginDef {
  id: string;
  name: string;
  category: PluginCategory;
  description: string;
  website?: string;
  authLabel: string;
  authType: PluginCatalogItem['authType'];
  supportsLiveVerify: boolean;
  supportsActions: boolean;
  extraFields?: PluginCatalogItem['extraFields'];
  actions?: PluginCatalogItem['actions'];
}

const BUILTIN_PLUGINS: BuiltInPluginDef[] = [
  // Code & Git
  {
    id: 'github',
    name: 'GitHub',
    category: 'Code & Git',
    description: 'Inspect repositories, browse files, manage issues, and push code updates directly.',
    website: 'https://github.com',
    authLabel: 'Personal Access Token (repo scope)',
    authType: 'token',
    supportsLiveVerify: true,
    supportsActions: true,
    actions: [
      { id: 'list_repos', label: 'List Repositories', description: 'List your accessible GitHub repositories.' },
      {
        id: 'repo_info',
        label: 'Inspect Repository',
        description: 'View stars, default branch, language, and root files.',
        fields: [{ name: 'repo', label: 'Repository (owner/name)', placeholder: 'octocat/Hello-World', required: true }],
      },
      {
        id: 'list_issues',
        label: 'List Issues',
        description: 'List open issues for a repository.',
        fields: [{ name: 'repo', label: 'Repository (owner/name)', placeholder: 'octocat/Hello-World', required: true }],
      },
      {
        id: 'read_file',
        label: 'Read File',
        description: 'Read a text file from a repository.',
        fields: [
          { name: 'repo', label: 'Repository (owner/name)', placeholder: 'octocat/Hello-World', required: true },
          { name: 'path', label: 'File path', placeholder: 'README.md', required: true },
        ],
      },
      {
        id: 'create_issue',
        label: 'Create Issue',
        description: 'Open a new issue in a GitHub repository.',
        sensitive: true,
        fields: [
          { name: 'repo', label: 'Repository (owner/name)', placeholder: 'octocat/Hello-World', required: true },
          { name: 'title', label: 'Issue title', placeholder: 'Fix responsive layout on mobile', required: true },
          { name: 'body', label: 'Description', placeholder: 'Details...', type: 'textarea' },
        ],
      },
      {
        id: 'create_or_update_file',
        label: 'Commit File Change',
        description: 'Create or update a file directly in a repository branch.',
        sensitive: true,
        fields: [
          { name: 'repo', label: 'Repository (owner/name)', placeholder: 'octocat/Hello-World', required: true },
          { name: 'path', label: 'File path', placeholder: 'docs/notes.md', required: true },
          { name: 'message', label: 'Commit message', placeholder: 'Update notes via Rare', required: true },
          { name: 'content', label: 'File content', placeholder: 'Hello from Rare', required: true, type: 'textarea' },
          { name: 'branch', label: 'Branch (optional)', placeholder: 'main' },
        ],
      },
    ],
  },
  { id: 'gitlab', name: 'GitLab', category: 'Code & Git', description: 'Access repositories, merge requests, pipelines, and issues.', website: 'https://gitlab.com', authLabel: 'Personal Access Token', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'bitbucket', name: 'Bitbucket', category: 'Code & Git', description: 'Connect Bitbucket repos, pull requests, and CI builds.', website: 'https://bitbucket.org', authLabel: 'App Password / Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'docker-hub', name: 'Docker Hub', category: 'Code & Git', description: 'Manage container repositories and image tags.', website: 'https://hub.docker.com', authLabel: 'Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'npm', name: 'npm Registry', category: 'Code & Git', description: 'Inspect packages, versions, and publish metadata.', website: 'https://www.npmjs.com', authLabel: 'npm Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'sourcegraph', name: 'Sourcegraph', category: 'Code & Git', description: 'Search code across multi-repo workspaces.', website: 'https://sourcegraph.com', authLabel: 'Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Hosting & Cloud
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'Hosting & Cloud',
    description: 'List projects, inspect live deployments, and trigger redeploys.',
    website: 'https://vercel.com',
    authLabel: 'Vercel Access Token',
    authType: 'token',
    supportsLiveVerify: true,
    supportsActions: true,
    actions: [
      { id: 'list_projects', label: 'List Projects', description: 'List your Vercel projects and frameworks.' },
      { id: 'list_deployments', label: 'List Deployments', description: 'Show recent deployments and statuses.' },
      {
        id: 'redeploy',
        label: 'Trigger Redeploy',
        description: 'Redeploy an existing Vercel deployment.',
        sensitive: true,
        fields: [
          { name: 'deploymentId', label: 'Deployment ID', placeholder: 'dpl_...', required: true },
          { name: 'name', label: 'Project name', placeholder: 'my-app', required: true },
        ],
      },
    ],
  },
  { id: 'netlify', name: 'Netlify', category: 'Hosting & Cloud', description: 'Manage sites, deploy previews, and environment configs.', website: 'https://netlify.com', authLabel: 'Personal Access Token', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'cloudflare', name: 'Cloudflare', category: 'Hosting & Cloud', description: 'Manage Workers, Pages, DNS zones, and R2 storage.', website: 'https://cloudflare.com', authLabel: 'API Token', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'render', name: 'Render', category: 'Hosting & Cloud', description: 'Inspect web services, background workers, and deploy logs.', website: 'https://render.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'railway', name: 'Railway', category: 'Hosting & Cloud', description: 'Monitor cloud services, databases, and deployments.', website: 'https://railway.app', authLabel: 'API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'fly-io', name: 'Fly.io', category: 'Hosting & Cloud', description: 'Manage globally distributed apps and machines.', website: 'https://fly.io', authLabel: 'Fly API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'digitalocean', name: 'DigitalOcean', category: 'Hosting & Cloud', description: 'Control droplets, App Platform apps, and clusters.', website: 'https://digitalocean.com', authLabel: 'Personal Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'aws', name: 'Amazon Web Services', category: 'Hosting & Cloud', description: 'Connect AWS S3, Lambda, EC2, and CloudWatch APIs.', website: 'https://aws.amazon.com', authLabel: 'IAM Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'gcp', name: 'Google Cloud', category: 'Hosting & Cloud', description: 'Connect Cloud Run, Storage, BigQuery, and IAM.', website: 'https://cloud.google.com', authLabel: 'OAuth / Service Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'azure', name: 'Microsoft Azure', category: 'Hosting & Cloud', description: 'Connect Azure App Service, Functions, and Blob Storage.', website: 'https://azure.microsoft.com', authLabel: 'Bearer Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'heroku', name: 'Heroku', category: 'Hosting & Cloud', description: 'Manage dynos, add-ons, and release pipelines.', website: 'https://heroku.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Databases & Auth
  {
    id: 'supabase',
    name: 'Supabase',
    category: 'Databases & Auth',
    description: 'Inspect projects, database tables, auth, and edge functions.',
    website: 'https://supabase.com',
    authLabel: 'Access Token (Management PAT) or Anon/Service Key',
    authType: 'url_and_key',
    supportsLiveVerify: true,
    supportsActions: true,
    extraFields: [{ name: 'projectUrl', label: 'Project URL (optional for PAT)', placeholder: 'https://xyz.supabase.co' }],
    actions: [
      { id: 'list_projects', label: 'List Projects', description: 'List Supabase projects (uses Management PAT).' },
      {
        id: 'read_table',
        label: 'Read Table Rows',
        description: 'Fetch up to 25 rows from a table (requires Project URL + API key).',
        fields: [{ name: 'table', label: 'Table name', placeholder: 'profiles', required: true }],
      },
    ],
  },
  { id: 'firebase', name: 'Firebase', category: 'Databases & Auth', description: 'Connect Firestore, Auth, Storage, and Hosting.', website: 'https://firebase.google.com', authLabel: 'Service Token / API Key', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'neon', name: 'Neon Postgres', category: 'Databases & Auth', description: 'Serverless Postgres branches, endpoints, and SQL stats.', website: 'https://neon.tech', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'planetscale', name: 'PlanetScale', category: 'Databases & Auth', description: 'Serverless MySQL schemas, branches, and deploy requests.', website: 'https://planetscale.com', authLabel: 'Service Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'mongodb', name: 'MongoDB Atlas', category: 'Databases & Auth', description: 'Manage Atlas clusters, collections, and Data API.', website: 'https://mongodb.com/atlas', authLabel: 'Data API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'turso', name: 'Turso', category: 'Databases & Auth', description: 'Edge SQLite databases and replication tokens.', website: 'https://turso.tech', authLabel: 'Auth Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'upstash', name: 'Upstash Redis', category: 'Databases & Auth', description: 'Serverless Redis REST commands and queues.', website: 'https://upstash.com', authLabel: 'REST Token', authType: 'url_and_key', supportsLiveVerify: false, supportsActions: false, extraFields: [{ name: 'projectUrl', label: 'REST URL', placeholder: 'https://...upstash.io' }] },
  { id: 'clerk', name: 'Clerk Auth', category: 'Databases & Auth', description: 'Inspect users, organizations, and auth sessions.', website: 'https://clerk.com', authLabel: 'Secret Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'auth0', name: 'Auth0', category: 'Databases & Auth', description: 'Manage identity tenants, apps, and user logs.', website: 'https://auth0.com', authLabel: 'Management Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'prisma-pulse', name: 'Prisma Data Platform', category: 'Databases & Auth', description: 'Connect Prisma Accelerate and Pulse events.', website: 'https://prisma.io', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Productivity
  { id: 'notion', name: 'Notion', category: 'Productivity', description: 'Search workspaces, read pages, and update databases.', website: 'https://notion.so', authLabel: 'Internal Integration Secret', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'linear', name: 'Linear', category: 'Productivity', description: 'Track engineering issues, cycles, and roadmaps.', website: 'https://linear.app', authLabel: 'Personal API Key', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'jira', name: 'Jira', category: 'Productivity', description: 'Query sprints, boards, and issue workflows.', website: 'https://atlassian.com/jira', authLabel: 'API Token', authType: 'url_and_key', supportsLiveVerify: false, supportsActions: false, extraFields: [{ name: 'projectUrl', label: 'Site URL', placeholder: 'https://your-team.atlassian.net' }] },
  { id: 'confluence', name: 'Confluence', category: 'Productivity', description: 'Search wiki spaces and technical specs.', website: 'https://atlassian.com/confluence', authLabel: 'API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'airtable', name: 'Airtable', category: 'Productivity', description: 'Read and automate bases, tables, and records.', website: 'https://airtable.com', authLabel: 'Personal Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'trello', name: 'Trello', category: 'Productivity', description: 'Manage boards, lists, and task cards.', website: 'https://trello.com', authLabel: 'API Key / Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'asana', name: 'Asana', category: 'Productivity', description: 'Track tasks, timelines, and project status.', website: 'https://asana.com', authLabel: 'Personal Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'monday', name: 'Monday.com', category: 'Productivity', description: 'Sync boards, items, and status updates.', website: 'https://monday.com', authLabel: 'API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'clickup', name: 'ClickUp', category: 'Productivity', description: 'Organize spaces, docs, goals, and tasks.', website: 'https://clickup.com', authLabel: 'Personal Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'google-calendar', name: 'Google Calendar', category: 'Productivity', description: 'View events, availability, and scheduling.', website: 'https://calendar.google.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'google-docs', name: 'Google Docs', category: 'Productivity', description: 'Read and draft documents via Workspace API.', website: 'https://docs.google.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'google-sheets', name: 'Google Sheets', category: 'Productivity', description: 'Read and update spreadsheets and formulas.', website: 'https://sheets.google.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'todoist', name: 'Todoist', category: 'Productivity', description: 'Manage personal tasks, labels, and projects.', website: 'https://todoist.com', authLabel: 'API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Messaging
  { id: 'slack', name: 'Slack', category: 'Messaging', description: 'Verify workspace, read channels, and post updates.', website: 'https://slack.com', authLabel: 'Bot User OAuth Token (xoxb-...)', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'discord', name: 'Discord Webhook', category: 'Messaging', description: 'Send alerts and summaries to a Discord channel.', website: 'https://discord.com', authLabel: 'Webhook URL', authType: 'webhook', supportsLiveVerify: true, supportsActions: false },
  { id: 'telegram', name: 'Telegram Bot', category: 'Messaging', description: 'Connect a Telegram Bot to send notifications and read updates.', website: 'https://core.telegram.org/bots', authLabel: 'Bot Token', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'whatsapp', name: 'WhatsApp Business', category: 'Messaging', description: 'Send approved messages via Meta Cloud API.', website: 'https://business.whatsapp.com', authLabel: 'System User Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'teams', name: 'Microsoft Teams', category: 'Messaging', description: 'Post adaptive cards and updates via webhook.', website: 'https://teams.microsoft.com', authLabel: 'Incoming Webhook URL', authType: 'webhook', supportsLiveVerify: false, supportsActions: false },
  { id: 'gmail', name: 'Gmail', category: 'Messaging', description: 'Search, read, and draft email threads via OAuth.', website: 'https://mail.google.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'resend', name: 'Resend', category: 'Messaging', description: 'Send transactional emails and check domain status.', website: 'https://resend.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'sendgrid', name: 'SendGrid', category: 'Messaging', description: 'Transactional email delivery and analytics.', website: 'https://sendgrid.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'twilio', name: 'Twilio', category: 'Messaging', description: 'Programmable SMS, WhatsApp, and voice messaging.', website: 'https://twilio.com', authLabel: 'Auth Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'mailgun', name: 'Mailgun', category: 'Messaging', description: 'Email routing, logs, and API delivery.', website: 'https://mailgun.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Design & Media
  { id: 'figma', name: 'Figma', category: 'Design & Media', description: 'Inspect files, design tokens, frames, and comments.', website: 'https://figma.com', authLabel: 'Personal Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'canva', name: 'Canva', category: 'Design & Media', description: 'Connect Canva designs and brand kits.', website: 'https://canva.com', authLabel: 'Connect API Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'cloudinary', name: 'Cloudinary', category: 'Design & Media', description: 'Upload, transform, and serve images and video.', website: 'https://cloudinary.com', authLabel: 'API Secret / Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'youtube', name: 'YouTube Data', category: 'Design & Media', description: 'Inspect channels, playlists, and video metadata.', website: 'https://youtube.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'spotify', name: 'Spotify', category: 'Design & Media', description: 'Control playback and manage playlists via OAuth.', website: 'https://spotify.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },

  // Analytics & Monitoring
  { id: 'sentry', name: 'Sentry', category: 'Analytics & Monitoring', description: 'Inspect production errors, stack traces, and releases.', website: 'https://sentry.io', authLabel: 'Auth Token', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'posthog', name: 'PostHog', category: 'Analytics & Monitoring', description: 'Query product analytics, feature flags, and funnels.', website: 'https://posthog.com', authLabel: 'Personal API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'datadog', name: 'Datadog', category: 'Analytics & Monitoring', description: 'Monitor metrics, APM traces, and alert status.', website: 'https://datadoghq.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'grafana', name: 'Grafana', category: 'Analytics & Monitoring', description: 'Query dashboards, Loki logs, and alerts.', website: 'https://grafana.com', authLabel: 'Service Account Token', authType: 'url_and_key', supportsLiveVerify: false, supportsActions: false, extraFields: [{ name: 'projectUrl', label: 'Grafana URL', placeholder: 'https://your-org.grafana.net' }] },
  { id: 'plausible', name: 'Plausible', category: 'Analytics & Monitoring', description: 'Privacy-first web traffic and event stats.', website: 'https://plausible.io', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Payments & Commerce
  { id: 'stripe', name: 'Stripe', category: 'Payments & Commerce', description: 'Verify account, inspect charges, customers, and subscriptions.', website: 'https://stripe.com', authLabel: 'Restricted API Key (rk_...)', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'shopify', name: 'Shopify', category: 'Payments & Commerce', description: 'Read products, orders, inventory, and store metadata.', website: 'https://shopify.com', authLabel: 'Admin API Token', authType: 'url_and_key', supportsLiveVerify: false, supportsActions: false, extraFields: [{ name: 'projectUrl', label: 'Store Domain', placeholder: 'https://store.myshopify.com' }] },
  { id: 'paypal', name: 'PayPal', category: 'Payments & Commerce', description: 'Track invoices, payouts, and payment status.', website: 'https://paypal.com', authLabel: 'REST Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'lemonsqueezy', name: 'Lemon Squeezy', category: 'Payments & Commerce', description: 'Track digital sales, license keys, and MRR.', website: 'https://lemonsqueezy.com', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Automation & AI
  { id: 'huggingface', name: 'Hugging Face', category: 'Automation & AI', description: 'Browse models, datasets, spaces, and inference API.', website: 'https://huggingface.co', authLabel: 'User Access Token (hf_...)', authType: 'token', supportsLiveVerify: true, supportsActions: false },
  { id: 'replicate', name: 'Replicate', category: 'Automation & AI', description: 'Run open-source image, audio, and video models.', website: 'https://replicate.com', authLabel: 'API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'zapier', name: 'Zapier Webhook', category: 'Automation & AI', description: 'Trigger Zapier workflows across 7,000+ apps.', website: 'https://zapier.com', authLabel: 'Catch Hook URL', authType: 'webhook', supportsLiveVerify: false, supportsActions: false },
  { id: 'make', name: 'Make.com', category: 'Automation & AI', description: 'Trigger Make scenarios via custom webhook.', website: 'https://make.com', authLabel: 'Webhook URL', authType: 'webhook', supportsLiveVerify: false, supportsActions: false },
  { id: 'n8n', name: 'n8n Workflow', category: 'Automation & AI', description: 'Connect self-hosted n8n automation webhooks.', website: 'https://n8n.io', authLabel: 'Webhook / API Key', authType: 'url_and_key', supportsLiveVerify: false, supportsActions: false, extraFields: [{ name: 'projectUrl', label: 'n8n URL', placeholder: 'https://n8n.example.com' }] },
  { id: 'elevenlabs', name: 'ElevenLabs', category: 'Automation & AI', description: 'Natural TTS and live voice cloning integration.', website: 'https://elevenlabs.io', authLabel: 'API Key', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // Storage & CMS
  { id: 'google-drive', name: 'Google Drive', category: 'Storage', description: 'Search, read, and organize Drive files via OAuth.', website: 'https://drive.google.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'dropbox', name: 'Dropbox', category: 'Storage', description: 'Access folders, shared links, and synced docs.', website: 'https://dropbox.com', authLabel: 'Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'onedrive', name: 'OneDrive', category: 'Storage', description: 'Connect Microsoft OneDrive files and folders.', website: 'https://onedrive.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'box', name: 'Box', category: 'Storage', description: 'Enterprise content storage and file metadata.', website: 'https://box.com', authLabel: 'Developer Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'wordpress', name: 'WordPress', category: 'Storage', description: 'Draft posts, manage pages, and media library.', website: 'https://wordpress.org', authLabel: 'Application Password', authType: 'url_and_key', supportsLiveVerify: false, supportsActions: false, extraFields: [{ name: 'projectUrl', label: 'Site URL', placeholder: 'https://your-site.com' }] },
  { id: 'webflow', name: 'Webflow', category: 'Storage', description: 'Update CMS collections and publish sites.', website: 'https://webflow.com', authLabel: 'Site API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'sanity', name: 'Sanity CMS', category: 'Storage', description: 'Query GROQ content and edit structured docs.', website: 'https://sanity.io', authLabel: 'API Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'contentful', name: 'Contentful', category: 'Storage', description: 'Read and manage headless CMS content models.', website: 'https://contentful.com', authLabel: 'Management Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },

  // CRM & Support
  { id: 'hubspot', name: 'HubSpot', category: 'CRM & Support', description: 'Query CRM contacts, deals, companies, and tickets.', website: 'https://hubspot.com', authLabel: 'Private App Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
  { id: 'salesforce', name: 'Salesforce', category: 'CRM & Support', description: 'Connect accounts, opportunities, and leads.', website: 'https://salesforce.com', authLabel: 'OAuth Token', authType: 'oauth_ready', supportsLiveVerify: false, supportsActions: false },
  { id: 'zendesk', name: 'Zendesk', category: 'CRM & Support', description: 'Read support tickets, macros, and customer history.', website: 'https://zendesk.com', authLabel: 'API Token', authType: 'url_and_key', supportsLiveVerify: false, supportsActions: false, extraFields: [{ name: 'projectUrl', label: 'Zendesk Subdomain URL', placeholder: 'https://your-org.zendesk.com' }] },
  { id: 'intercom', name: 'Intercom', category: 'CRM & Support', description: 'Inspect conversations, contacts, and help articles.', website: 'https://intercom.io', authLabel: 'Access Token', authType: 'token', supportsLiveVerify: false, supportsActions: false },
];

export function listPluginsForOwner(ownerId: string): PluginCatalogItem[] {
  const store = loadStore();
  const metaMap = store.pluginMetadata?.[ownerId] || {};
  const customs = store.customPlugins?.[ownerId] || [];

  const builtins: PluginCatalogItem[] = BUILTIN_PLUGINS.map((def) => {
    const meta = metaMap[def.id];
    const hasToken = Boolean(getPluginToken(ownerId, def.id));
    const connected = Boolean(meta?.connected && hasToken);
    return {
      ...def,
      connected,
      accountLabel: connected ? meta?.accountLabel : undefined,
      last4: connected ? meta?.last4 : undefined,
      verifiedAt: connected ? meta?.verifiedAt : undefined,
    };
  });

  const customItems: PluginCatalogItem[] = customs.map((c) => {
    const meta = metaMap[c.id];
    const hasToken = Boolean(getPluginToken(ownerId, c.id));
    const connected = Boolean(meta?.connected && hasToken);
    return {
      id: c.id,
      name: c.name,
      category: 'Custom',
      description: c.description,
      website: c.baseUrl,
      authLabel: `${c.authHeader} credential`,
      authType: 'custom',
      supportsLiveVerify: Boolean(c.healthPath),
      supportsActions: true,
      isCustom: true,
      baseUrl: c.baseUrl,
      authHeader: c.authHeader,
      healthPath: c.healthPath,
      connected,
      accountLabel: connected ? meta?.accountLabel || c.baseUrl : undefined,
      last4: connected ? meta?.last4 : undefined,
      verifiedAt: connected ? meta?.verifiedAt : undefined,
      actions: [
        {
          id: 'custom_request',
          label: 'Send API Request',
          description: `Call an endpoint under ${c.baseUrl}.`,
          fields: [
            { name: 'path', label: 'Relative path', placeholder: '/v1/status', required: true },
            { name: 'method', label: 'HTTP method (GET/POST)', placeholder: 'GET' },
            { name: 'body', label: 'JSON body (optional)', placeholder: '{}', type: 'textarea' },
          ],
        },
      ],
    };
  });

  return [...builtins, ...customItems];
}

// ---------------------------------------------------------------------------
// Live Connection Verification
// ---------------------------------------------------------------------------
export async function verifyPluginCredential(
  pluginId: string,
  token: string,
  extraFields: Record<string, string> = {},
  customBaseUrl?: string,
  customAuthHeader?: string,
  customHealthPath?: string
): Promise<{ ok: boolean; accountLabel?: string; error?: string }> {
  const clean = token.trim();
  if (!clean) return { ok: false, error: 'Enter a token or credential first.' };

  try {
    if (pluginId === 'github') {
      const r = await fetch('https://api.github.com/user', {
        headers: { Authorization: `Bearer ${clean}`, Accept: 'application/vnd.github+json', 'User-Agent': 'RareSpecials' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `GitHub returned HTTP ${r.status}. Check token scopes.` };
      const d = (await r.json()) as { login?: string };
      return { ok: true, accountLabel: d.login ? `@${d.login}` : 'GitHub account' };
    }

    if (pluginId === 'vercel') {
      const r = await fetch('https://api.vercel.com/v2/user', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Vercel returned HTTP ${r.status}.` };
      const d = (await r.json()) as { user?: { username?: string; email?: string } };
      return { ok: true, accountLabel: d.user?.username || d.user?.email || 'Vercel account' };
    }

    if (pluginId === 'supabase') {
      if (extraFields.projectUrl) {
        const checked = validateExternalUrl(extraFields.projectUrl);
        if (!checked.ok) return { ok: false, error: checked.reason };
        const restUrl = `${extraFields.projectUrl.replace(/\/+$/, '')}/rest/v1/`;
        const r = await fetch(restUrl, {
          headers: { apikey: clean, Authorization: `Bearer ${clean}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok && r.status !== 200) return { ok: false, error: `Supabase project returned HTTP ${r.status}.` };
        return { ok: true, accountLabel: new URL(extraFields.projectUrl).hostname };
      }
      const r = await fetch('https://api.supabase.com/v1/projects', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Supabase API returned HTTP ${r.status}. Provide a Management PAT or Project URL.` };
      const list = (await r.json()) as Array<{ name?: string }>;
      return { ok: true, accountLabel: `${Array.isArray(list) ? list.length : 0} projects` };
    }

    if (pluginId === 'netlify') {
      const r = await fetch('https://api.netlify.com/api/v1/user', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Netlify returned HTTP ${r.status}.` };
      const d = (await r.json()) as { email?: string; full_name?: string };
      return { ok: true, accountLabel: d.full_name || d.email || 'Netlify' };
    }

    if (pluginId === 'gitlab') {
      const r = await fetch('https://gitlab.com/api/v4/user', {
        headers: { 'PRIVATE-TOKEN': clean },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `GitLab returned HTTP ${r.status}.` };
      const d = (await r.json()) as { username?: string };
      return { ok: true, accountLabel: d.username ? `@${d.username}` : 'GitLab' };
    }

    if (pluginId === 'linear') {
      const r = await fetch('https://api.linear.app/graphql', {
        method: 'POST',
        headers: { Authorization: clean, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '{ viewer { name email } }' }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Linear returned HTTP ${r.status}.` };
      const d = (await r.json()) as { data?: { viewer?: { name?: string } } };
      if (!d.data?.viewer) return { ok: false, error: 'Linear token invalid.' };
      return { ok: true, accountLabel: d.data.viewer.name || 'Linear' };
    }

    if (pluginId === 'notion') {
      const r = await fetch('https://api.notion.com/v1/users/me', {
        headers: { Authorization: `Bearer ${clean}`, 'Notion-Version': '2022-06-28' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Notion returned HTTP ${r.status}.` };
      const d = (await r.json()) as { name?: string };
      return { ok: true, accountLabel: d.name || 'Notion integration' };
    }

    if (pluginId === 'slack') {
      const r = await fetch('https://slack.com/api/auth.test', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      const d = (await r.json()) as { ok?: boolean; team?: string; user?: string; error?: string };
      if (!d.ok) return { ok: false, error: `Slack auth failed: ${d.error || 'invalid token'}.` };
      return { ok: true, accountLabel: d.team || d.user || 'Slack workspace' };
    }

    if (pluginId === 'discord') {
      const checked = validateExternalUrl(clean);
      if (!checked.ok || !checked.url.hostname.includes('discord')) {
        return { ok: false, error: 'Enter a valid https://discord.com/api/webhooks/... URL.' };
      }
      const r = await fetch(clean, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) return { ok: false, error: `Discord webhook returned HTTP ${r.status}.` };
      const d = (await r.json()) as { name?: string };
      return { ok: true, accountLabel: d.name || 'Discord webhook' };
    }

    if (pluginId === 'telegram') {
      const r = await fetch(`https://api.telegram.org/bot${encodeURIComponent(clean)}/getMe`, {
        signal: AbortSignal.timeout(10_000),
      });
      const d = (await r.json()) as { ok?: boolean; result?: { username?: string } };
      if (!d.ok) return { ok: false, error: 'Invalid Telegram bot token.' };
      return { ok: true, accountLabel: d.result?.username ? `@${d.result.username}` : 'Telegram Bot' };
    }

    if (pluginId === 'cloudflare') {
      const r = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      const d = (await r.json()) as { success?: boolean };
      if (!r.ok || !d.success) return { ok: false, error: 'Cloudflare token could not be verified.' };
      return { ok: true, accountLabel: 'Cloudflare API' };
    }

    if (pluginId === 'resend') {
      const r = await fetch('https://api.resend.com/domains', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Resend returned HTTP ${r.status}.` };
      return { ok: true, accountLabel: 'Resend verified' };
    }

    if (pluginId === 'stripe') {
      const r = await fetch('https://api.stripe.com/v1/account', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Stripe returned HTTP ${r.status}.` };
      const d = (await r.json()) as { business_profile?: { name?: string }; email?: string };
      return { ok: true, accountLabel: d.business_profile?.name || d.email || 'Stripe' };
    }

    if (pluginId === 'sentry') {
      const r = await fetch('https://sentry.io/api/0/organizations/', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Sentry returned HTTP ${r.status}.` };
      const d = (await r.json()) as Array<{ slug?: string }>;
      return { ok: true, accountLabel: d[0]?.slug || 'Sentry' };
    }

    if (pluginId === 'huggingface') {
      const r = await fetch('https://huggingface.co/api/whoami-v2', {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Hugging Face returned HTTP ${r.status}.` };
      const d = (await r.json()) as { name?: string };
      return { ok: true, accountLabel: d.name ? `@${d.name}` : 'Hugging Face' };
    }

    if (customBaseUrl && customHealthPath) {
      const fullUrl = `${customBaseUrl.replace(/\/+$/, '')}/${customHealthPath.replace(/^\/+/, '')}`;
      const checked = validateExternalUrl(fullUrl);
      if (!checked.ok) return { ok: false, error: checked.reason };
      const headerName = customAuthHeader || 'Authorization';
      const headerVal = headerName.toLowerCase() === 'authorization' ? `Bearer ${clean}` : clean;
      const r = await fetch(fullUrl, {
        headers: { [headerName]: headerVal },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return { ok: false, error: `Health endpoint returned HTTP ${r.status}.` };
      return { ok: true, accountLabel: checked.url.hostname };
    }

    // Stored honestly without inventing a fake ping
    return { ok: true, accountLabel: 'Saved (unverified)' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Verification request failed.' };
  }
}

// ---------------------------------------------------------------------------
// Live Action Executor (GitHub, Vercel, Supabase, Custom REST)
// ---------------------------------------------------------------------------
export async function executePluginAction(
  ownerId: string,
  pluginId: string,
  action: string,
  params: Record<string, unknown> = {}
): Promise<{ ok: boolean; summary: string; data?: unknown; error?: string }> {
  const token = getPluginToken(ownerId, pluginId);
  if (!token) {
    return { ok: false, summary: '', error: `Plugin "${pluginId}" is not connected yet. Connect it in Plugins.` };
  }
  const extra = getPluginExtra(ownerId, pluginId);

  try {
    if (pluginId === 'github') {
      const ghHeaders = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'RareSpecials',
        'Content-Type': 'application/json',
      };

      if (action === 'list_repos') {
        const r = await fetch('https://api.github.com/user/repos?sort=updated&per_page=15', {
          headers: ghHeaders,
          signal: AbortSignal.timeout(12_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `GitHub HTTP ${r.status}` };
        const repos = (await r.json()) as Array<{ full_name: string; private: boolean; language?: string; stargazers_count?: number; html_url: string }>;
        const formatted = repos.map((x) => ({
          name: x.full_name,
          private: x.private,
          language: x.language || '—',
          stars: x.stargazers_count || 0,
          url: x.html_url,
        }));
        return { ok: true, summary: `Found ${formatted.length} GitHub repositories.`, data: formatted };
      }

      const repo = String(params.repo || '').trim();
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        return { ok: false, summary: '', error: 'Provide a valid repository in owner/name format.' };
      }

      if (action === 'repo_info') {
        const [metaRes, treeRes] = await Promise.all([
          fetch(`https://api.github.com/repos/${repo}`, { headers: ghHeaders, signal: AbortSignal.timeout(10_000) }),
          fetch(`https://api.github.com/repos/${repo}/contents/`, { headers: ghHeaders, signal: AbortSignal.timeout(10_000) }),
        ]);
        if (!metaRes.ok) return { ok: false, summary: '', error: `GitHub repo lookup failed (HTTP ${metaRes.status}).` };
        const meta = (await metaRes.json()) as { full_name: string; description?: string; default_branch: string; language?: string; stargazers_count: number; open_issues_count: number };
        const files = treeRes.ok ? ((await treeRes.json()) as Array<{ name: string; type: string }>).map((f) => `${f.name}${f.type === 'dir' ? '/' : ''}`) : [];
        return { ok: true, summary: `${meta.full_name} (${meta.default_branch}) — ${files.length} root entries.`, data: { ...meta, rootFiles: files } };
      }

      if (action === 'list_issues') {
        const r = await fetch(`https://api.github.com/repos/${repo}/issues?state=open&per_page=15`, {
          headers: ghHeaders,
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `GitHub issues HTTP ${r.status}` };
        const issues = (await r.json()) as Array<{ number: number; title: string; state: string; html_url: string }>;
        return {
          ok: true,
          summary: `Found ${issues.length} open issues in ${repo}.`,
          data: issues.map((i) => ({ number: i.number, title: i.title, state: i.state, url: i.html_url })),
        };
      }

      if (action === 'read_file') {
        const filePath = String(params.path || '').replace(/^\/+/, '').trim();
        if (!filePath) return { ok: false, summary: '', error: 'Provide a file path.' };
        const r = await fetch(`https://api.github.com/repos/${repo}/contents/${filePath}`, {
          headers: ghHeaders,
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `GitHub file read HTTP ${r.status}` };
        const d = (await r.json()) as { name?: string; content?: string; encoding?: string };
        const text = d.content && d.encoding === 'base64' ? Buffer.from(d.content, 'base64').toString('utf8').slice(0, 12_000) : '';
        return { ok: true, summary: `Read ${filePath} from ${repo}.`, data: { path: filePath, content: text } };
      }

      if (action === 'create_issue') {
        const title = String(params.title || '').trim();
        if (!title) return { ok: false, summary: '', error: 'Issue title is required.' };
        const r = await fetch(`https://api.github.com/repos/${repo}/issues`, {
          method: 'POST',
          headers: ghHeaders,
          body: JSON.stringify({ title, body: String(params.body || '') }),
          signal: AbortSignal.timeout(12_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `GitHub create issue HTTP ${r.status}` };
        const created = (await r.json()) as { number: number; html_url: string; title: string };
        return { ok: true, summary: `Created issue #${created.number}: ${created.title}`, data: created };
      }

      if (action === 'create_or_update_file') {
        const filePath = String(params.path || '').replace(/^\/+/, '').trim();
        const message = String(params.message || 'Update via Rare').trim();
        const content = String(params.content ?? '');
        const branch = String(params.branch || '').trim() || undefined;
        if (!filePath) return { ok: false, summary: '', error: 'File path is required.' };

        let existingSha: string | undefined;
        const checkUrl = `https://api.github.com/repos/${repo}/contents/${filePath}${branch ? `?ref=${encodeURIComponent(branch)}` : ''}`;
        const existingRes = await fetch(checkUrl, { headers: ghHeaders, signal: AbortSignal.timeout(8_000) });
        if (existingRes.ok) {
          const existing = (await existingRes.json()) as { sha?: string };
          existingSha = existing.sha;
        }

        const r = await fetch(`https://api.github.com/repos/${repo}/contents/${filePath}`, {
          method: 'PUT',
          headers: ghHeaders,
          body: JSON.stringify({
            message,
            content: Buffer.from(content, 'utf8').toString('base64'),
            sha: existingSha,
            ...(branch ? { branch } : {}),
          }),
          signal: AbortSignal.timeout(12_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `GitHub commit HTTP ${r.status}` };
        const saved = (await r.json()) as { content?: { html_url?: string }; commit?: { sha?: string } };
        return {
          ok: true,
          summary: `${existingSha ? 'Updated' : 'Created'} ${filePath} in ${repo}.`,
          data: { url: saved.content?.html_url, sha: saved.commit?.sha },
        };
      }
    }

    if (pluginId === 'vercel') {
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      if (action === 'list_projects') {
        const r = await fetch('https://api.vercel.com/v9/projects?limit=15', { headers, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return { ok: false, summary: '', error: `Vercel HTTP ${r.status}` };
        const d = (await r.json()) as { projects?: Array<{ id: string; name: string; framework?: string; latestDeployments?: Array<{ url?: string; readyState?: string }> }> };
        const items = (d.projects || []).map((p) => ({
          id: p.id,
          name: p.name,
          framework: p.framework || 'web',
          latestState: p.latestDeployments?.[0]?.readyState || '—',
          latestUrl: p.latestDeployments?.[0]?.url ? `https://${p.latestDeployments[0].url}` : undefined,
        }));
        return { ok: true, summary: `Found ${items.length} Vercel projects.`, data: items };
      }

      if (action === 'list_deployments') {
        const r = await fetch('https://api.vercel.com/v6/deployments?limit=12', { headers, signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return { ok: false, summary: '', error: `Vercel deployments HTTP ${r.status}` };
        const d = (await r.json()) as { deployments?: Array<{ uid: string; name: string; url: string; state: string; created: number }> };
        const items = (d.deployments || []).map((x) => ({
          id: x.uid,
          name: x.name,
          state: x.state,
          url: `https://${x.url}`,
        }));
        return { ok: true, summary: `Found ${items.length} recent Vercel deployments.`, data: items };
      }

      if (action === 'redeploy') {
        const deploymentId = String(params.deploymentId || '').trim();
        const name = String(params.name || '').trim();
        if (!deploymentId || !name) return { ok: false, summary: '', error: 'Deployment ID and project name are required.' };
        const r = await fetch('https://api.vercel.com/v13/deployments', {
          method: 'POST',
          headers,
          body: JSON.stringify({ name, deploymentId }),
          signal: AbortSignal.timeout(12_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `Vercel redeploy HTTP ${r.status}` };
        const created = (await r.json()) as { id?: string; url?: string; readyState?: string };
        return { ok: true, summary: `Triggered redeploy for ${name}.`, data: created };
      }
    }

    if (pluginId === 'supabase') {
      if (action === 'list_projects') {
        const r = await fetch('https://api.supabase.com/v1/projects', {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `Supabase HTTP ${r.status}. Requires a Management PAT.` };
        const list = (await r.json()) as Array<{ id: string; name: string; region: string; status: string }>;
        return { ok: true, summary: `Found ${list.length} Supabase projects.`, data: list };
      }

      if (action === 'read_table') {
        const projectUrl = extra.projectUrl?.replace(/\/+$/, '');
        const table = String(params.table || '').replace(/[^a-zA-Z0-9_]/g, '');
        if (!projectUrl || !table) {
          return { ok: false, summary: '', error: 'Connect Supabase with a Project URL and provide a valid table name.' };
        }
        const checked = validateExternalUrl(projectUrl);
        if (!checked.ok) return { ok: false, summary: '', error: checked.reason };
        const r = await fetch(`${projectUrl}/rest/v1/${table}?select=*&limit=25`, {
          headers: { apikey: token, Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) return { ok: false, summary: '', error: `Supabase table HTTP ${r.status}` };
        const rows = (await r.json()) as unknown[];
        return { ok: true, summary: `Fetched ${rows.length} rows from "${table}".`, data: rows };
      }
    }

    // Custom plugin generic request (SSRF-safe)
    const store = loadStore();
    const custom = (store.customPlugins?.[ownerId] || []).find((c) => c.id === pluginId);
    if (custom && action === 'custom_request') {
      const rel = String(params.path || '/').replace(/^\/+/, '');
      const fullUrl = `${custom.baseUrl.replace(/\/+$/, '')}/${rel}`;
      const checked = validateExternalUrl(fullUrl);
      if (!checked.ok) return { ok: false, summary: '', error: checked.reason };
      const method = String(params.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
      const headerName = custom.authHeader || 'Authorization';
      const headerVal = headerName.toLowerCase() === 'authorization' ? `Bearer ${token}` : token;
      const r = await fetch(fullUrl, {
        method,
        headers: { [headerName]: headerVal, 'Content-Type': 'application/json' },
        ...(method === 'POST' && params.body ? { body: String(params.body) } : {}),
        signal: AbortSignal.timeout(12_000),
      });
      const text = await r.text();
      return {
        ok: r.ok,
        summary: `${method} ${checked.url.pathname} → HTTP ${r.status}`,
        data: text.slice(0, 6000),
        error: r.ok ? undefined : `Upstream HTTP ${r.status}`,
      };
    }

    return { ok: false, summary: '', error: `Action "${action}" is not supported for plugin "${pluginId}".` };
  } catch (err) {
    return { ok: false, summary: '', error: err instanceof Error ? err.message : 'Plugin action failed.' };
  }
}

// ---------------------------------------------------------------------------
// Natural-language Plugin & Sensitive-Action Detector for Chat
// ---------------------------------------------------------------------------
export function detectPluginIntent(text: string): ChatPlannedAction | null {
  const lower = text.toLowerCase();

  // Sensitive GitHub commit/delete
  const repoMatch = text.match(/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/);
  if (/\b(delete|remove|drop|wipe|force push|destroy)\b/i.test(text) && /\b(repo|repository|branch|database|table|project|vercel|supabase|github)\b/i.test(text)) {
    return {
      kind: 'chat_execute',
      originalMessage: text,
      sensitive: true,
      summary: 'Destructive/sensitive request involving external repositories, projects, or data.',
    };
  }

  // GitHub create issue
  if (/\b(create|open|file|add)\b.*\bissue\b/i.test(text) && repoMatch) {
    const titleMatch = text.match(/(?:titled|called|named|:)\s*["']?([^"'\n]{3,100})["']?/i);
    return {
      kind: 'plugin_action',
      pluginId: 'github',
      action: 'create_issue',
      params: { repo: repoMatch[1], title: titleMatch?.[1]?.trim() || 'Issue created via Rare', body: text },
      sensitive: true,
      summary: `Create a GitHub issue in ${repoMatch[1]}`,
    };
  }

  // GitHub list issues
  if (/\b(issues?)\b/i.test(text) && repoMatch) {
    return {
      kind: 'plugin_action',
      pluginId: 'github',
      action: 'list_issues',
      params: { repo: repoMatch[1] },
      sensitive: false,
      summary: `List open GitHub issues in ${repoMatch[1]}`,
    };
  }

  // GitHub inspect repo
  if (/\b(inspect|check|show|browse|analyze)\b.*\b(repo|repository)\b/i.test(text) && repoMatch) {
    return {
      kind: 'plugin_action',
      pluginId: 'github',
      action: 'repo_info',
      params: { repo: repoMatch[1] },
      sensitive: false,
      summary: `Inspect GitHub repository ${repoMatch[1]}`,
    };
  }

  const isInformationalQuestion =
    /\b(how (?:do|can|does) you|how you|without (?:using )?(?:vercel|github|supabase)|instead of (?:vercel|github|supabase)|don'?t use (?:vercel|github|supabase)|no (?:vercel|github|supabase)|what is (?:vercel|github|supabase)|your own)\b/i.test(
      lower
    );

  // GitHub list repos
  if (!isInformationalQuestion && /\b(list|show|get|my)\b.*\b(github\s+repos?|repositories)\b/i.test(lower)) {
    return {
      kind: 'plugin_action',
      pluginId: 'github',
      action: 'list_repos',
      params: {},
      sensitive: false,
      summary: 'List your connected GitHub repositories',
    };
  }

  // Vercel list deployments / projects
  if (!isInformationalQuestion && /\bvercel\b/i.test(lower) && /\b(list|show|check|get|my)\b/i.test(lower) && /\b(deploy|deployments?)\b/i.test(lower)) {
    return {
      kind: 'plugin_action',
      pluginId: 'vercel',
      action: 'list_deployments',
      params: {},
      sensitive: false,
      summary: 'List recent Vercel deployments',
    };
  }
  if (!isInformationalQuestion && /\bvercel\b/i.test(lower) && /\b(list|show|check|get|my)\b/i.test(lower) && /\b(projects?|apps?|sites?)\b/i.test(lower)) {
    return {
      kind: 'plugin_action',
      pluginId: 'vercel',
      action: 'list_projects',
      params: {},
      sensitive: false,
      summary: 'List your Vercel projects',
    };
  }

  // Supabase list projects
  if (!isInformationalQuestion && /\bsupabase\b/i.test(lower) && /\b(projects?|list|show|check)\b/i.test(lower)) {
    return {
      kind: 'plugin_action',
      pluginId: 'supabase',
      action: 'list_projects',
      params: {},
      sensitive: false,
      summary: 'List your Supabase projects',
    };
  }

  // Sensitive general actions (send email/payment/auth changes)
  if (/\b(send\s+(?:an?\s+)?email|charge\s+card|refund|transfer\s+money|pay\s+\$?\d+|delete\s+all\s+data|wipe\s+history|revoke\s+keys?)\b/i.test(text)) {
    return {
      kind: 'chat_execute',
      originalMessage: text,
      sensitive: true,
      summary: 'Sensitive external or destructive action requiring explicit permission.',
    };
  }

  return null;
}

export function isSensitiveTaskText(text: string): boolean {
  return /\b(delete|remove|wipe|erase|format|factory reset|send\s+(?:an?\s+)?email|send\s+(?:a\s+)?message|whatsapp|transfer|payment|charge|refund|push\s+to\s+main|force\s+push|revoke|password|security)\b/i.test(
    text
  );
}
