// In-memory session token (never persisted in localStorage/sessionStorage)
let inMemoryToken: string | null = null;

export function setInMemoryToken(token: string | null): void {
  inMemoryToken = token;
}

export function buildHeaders(extra?: Record<string, string>, skipJson = false): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'RARE-Specials',
    ...(skipJson ? {} : { 'Content-Type': 'application/json' }),
    ...(extra || {}),
  };
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  return headers;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const isFormData = options.body instanceof FormData;
  const res = await fetch(url, {
    ...options,
    credentials: 'include',
    headers: buildHeaders(
      options.headers as Record<string, string> | undefined,
      isFormData
    ),
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) message = errBody.error;
    } catch {
      // keep fallback
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function statusLabel(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function statusTextClass(status: string): string {
  switch (status) {
    case 'succeeded':
    case 'healthy':
    case 'passed':
    case 'available':
    case 'approved':
    case 'implemented_and_tested':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'running':
    case 'planning':
    case 'queued':
    case 'reviewed':
      return 'text-accent';
    case 'waiting_for_user':
    case 'paused':
    case 'recovering':
    case 'degraded':
    case 'limit_reached':
    case 'warning':
    case 'partially_completed':
    case 'web_sandbox_only':
    case 'blocked_owner_credential':
      return 'text-amber-700 dark:text-amber-400';
    case 'failed':
    case 'unavailable':
    case 'blocked_by_policy':
    case 'rejected':
    case 'blocked_android_os':
      return 'text-red-700 dark:text-red-400';
    default:
      return 'text-neutral-600 dark:text-neutral-400';
  }
}

export function safeExternalUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}
