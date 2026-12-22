import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { UserProfile } from '../src/types.ts';
import { appendAudit, loadStore, persistStore } from './store.ts';

const SESSION_COOKIE_NAME = 'rare_session';
const GUEST_COOKIE_NAME = 'rare_guest';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

export interface AuthenticatedContext {
  user: UserProfile;
  ownerId: string;
  isGuest: boolean;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
    }
  }
}

export function computeInitials(name: string, email: string | null): string {
  const source = (name || email || 'G').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const usedSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return { hash, salt: usedSalt };
}

export function verifyPassword(password: string, expectedHash: string, salt: string): boolean {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    cookies[key] = val;
  }
  return cookies;
}

function setSessionCookie(req: Request, res: Response, name: string, value: string, maxAgeSec: number): void {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) {
    attrs.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  const existing = res.getHeader('Set-Cookie');
  const list = Array.isArray(existing)
    ? existing.map(String)
    : existing
      ? [String(existing)]
      : [];
  list.push(attrs.join('; '));
  res.setHeader('Set-Cookie', list);
}

export function clearSessionCookie(req: Request, res: Response): void {
  setSessionCookie(req, res, SESSION_COOKIE_NAME, '', 0);
}

export function createSession(req: Request, res: Response, userId: string): string {
  const store = loadStore();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  store.sessions[tokenHash] = {
    tokenHash,
    userId,
    isGuest: false,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
  };
  persistStore();
  setSessionCookie(req, res, SESSION_COOKIE_NAME, rawToken, Math.floor(SESSION_TTL_MS / 1000));
  return rawToken;
}

export function destroySession(req: Request, res: Response): void {
  const store = loadStore();
  const cookies = parseCookies(req.headers.cookie);
  const authHeader = req.headers.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const rawToken = bearer || cookies[SESSION_COOKIE_NAME];
  if (rawToken) {
    delete store.sessions[hashToken(rawToken)];
    persistStore();
  }
  clearSessionCookie(req, res);
}

export function defaultUserPreferences(): UserProfile['preferences'] {
  return {
    assistantName: 'Rare',
    preferredUserName: '',
    defaultModelId: 'gemini-helium',
    tapFeedbackEnabled: true,
    tapMarkerColor: '#1D4ED8',
    tapMarkerSize: 'md',
    wakePhraseEnabled: false,
    theme: 'light',
    accentColor: 'blue',
    updateChannel: 'web-stable',
    executionMode: 'work',
    permissionMode: 'auto',
    speedMode: 'fast',
    allowPaidFallback: false,
  };
}

export function buildGuestProfile(guestId: string): UserProfile {
  return {
    id: guestId,
    email: null,
    displayName: 'Guest session',
    initials: 'GS',
    isGuest: true,
    createdAt: new Date().toISOString(),
    preferences: defaultUserPreferences(),
  };
}

export function resolveAuth(req: Request, res: Response, next: NextFunction): void {
  const store = loadStore();
  const cookies = parseCookies(req.headers.cookie);
  const authHeader = req.headers.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const rawToken = bearer || cookies[SESSION_COOKIE_NAME];

  if (rawToken) {
    const tokenHash = hashToken(rawToken);
    const session = store.sessions[tokenHash];
    if (session && new Date(session.expiresAt).getTime() > Date.now()) {
      const userRec = store.users[session.userId];
      if (userRec) {
        userRec.profile.preferences = {
          ...defaultUserPreferences(),
          ...userRec.profile.preferences,
          allowPaidFallback: false,
        };
        req.auth = {
          user: userRec.profile,
          ownerId: userRec.profile.id,
          isGuest: false,
        };
        next();
        return;
      }
    }
  }

  let guestId = cookies[GUEST_COOKIE_NAME];
  if (!guestId || !/^guest-[a-z0-9]{12,48}$/.test(guestId)) {
    guestId = `guest-${crypto.randomBytes(12).toString('hex')}`;
    setSessionCookie(req, res, GUEST_COOKIE_NAME, guestId, Math.floor(SESSION_TTL_MS / 1000));
  }

  const storedGuest = store.users[guestId];
  const profile = storedGuest ? storedGuest.profile : buildGuestProfile(guestId);
  profile.preferences = {
    ...defaultUserPreferences(),
    ...profile.preferences,
    allowPaidFallback: false,
  };
  if (!storedGuest) {
    store.users[guestId] = { profile, passwordHash: '', passwordSalt: '' };
    persistStore();
  }

  req.auth = {
    user: profile,
    ownerId: guestId,
    isGuest: true,
  };
  next();
}

export function requireMutationGuard(req: Request, res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  const customHeader = req.headers['x-requested-with'];
  if (customHeader === 'RARE-Specials') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }
  res.status(403).json({ error: 'Cross-origin mutation blocked.' });
}

export function registerAccount(
  req: Request,
  res: Response,
  email: string,
  password: string,
  displayName: string
): { ok: true; user: UserProfile; token: string } | { ok: false; error: string } {
  const store = loadStore();
  const normalizedEmail = email.trim().toLowerCase();
  if (store.usersByEmail[normalizedEmail]) {
    return { ok: false, error: 'An account with this email already exists.' };
  }
  const cleanName = displayName.trim();
  const id = `usr-${crypto.randomUUID()}`;
  const { hash, salt } = hashPassword(password);
  const profile: UserProfile = {
    id,
    email: normalizedEmail,
    displayName: cleanName,
    initials: computeInitials(cleanName, normalizedEmail),
    isGuest: false,
    createdAt: new Date().toISOString(),
    preferences: defaultUserPreferences(),
  };
  store.users[id] = { profile, passwordHash: hash, passwordSalt: salt };
  store.usersByEmail[normalizedEmail] = id;
  persistStore();

  const token = createSession(req, res, id);
  appendAudit({
    ownerId: id,
    action: 'account.register',
    actor: normalizedEmail,
    outcome: 'succeeded',
    detail: 'Created local account with scrypt password hashing and isolated tenant space.',
  });
  return { ok: true, user: profile, token };
}

export function loginAccount(
  req: Request,
  res: Response,
  email: string,
  password: string
): { ok: true; user: UserProfile; token: string } | { ok: false; error: string } {
  const store = loadStore();
  const normalizedEmail = email.trim().toLowerCase();
  const userId = store.usersByEmail[normalizedEmail];
  if (!userId) {
    return { ok: false, error: 'Invalid email or password.' };
  }
  const record = store.users[userId];
  if (!record || !verifyPassword(password, record.passwordHash, record.passwordSalt)) {
    return { ok: false, error: 'Invalid email or password.' };
  }
  const token = createSession(req, res, userId);
  appendAudit({
    ownerId: userId,
    action: 'account.login',
    actor: normalizedEmail,
    outcome: 'succeeded',
    detail: 'Signed into Rare session.',
  });
  return { ok: true, user: record.profile, token };
}
