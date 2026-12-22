import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { UserProfile } from '../types.ts';
import { apiFetch, setInMemoryToken } from '../lib/api.ts';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (user: UserProfile) => void;
}

export function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body = mode === 'login' ? { email, password } : { displayName, email, password };
      const res = await apiFetch<{ user: UserProfile; token: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setInMemoryToken(res.token);
      onAuthenticated(res.user);
      setEmail('');
      setPassword('');
      setDisplayName('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rare-auth-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-lab bg-lab-surface p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="rare-auth-title" className="text-lg font-semibold text-lab">
              {mode === 'login' ? 'Sign in to Rare' : 'Create your Rare account'}
            </h2>
            <p className="mt-1 text-sm text-lab-subtle">
              Accounts isolate your tasks, documents, research, and audit history.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition-colors hover-lab hover:text-lab"
            aria-label="Close sign-in dialog"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-1 rounded-lg bg-lab-muted p-1 border border-lab">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`h-9 rounded-md text-sm font-medium transition-colors ${
 mode === 'login'
 ? 'bg-lab-surface text-lab shadow-xs border border-lab'
 : 'text-lab-muted hover:text-lab'
 }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError('');
            }}
            className={`h-9 rounded-md text-sm font-medium transition-colors ${
 mode === 'register'
 ? 'bg-lab-surface text-lab shadow-xs border border-lab'
 : 'text-lab-muted hover:text-lab'
 }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-sm font-medium text-lab-muted">
                Full name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Jordan Ellis"
                className="focus-accent mt-1.5 h-11 w-full rounded-lg border border-lab-strong bg-lab-surface px-3 text-sm text-neutral-900 outline-none border-lab dark:text-neutral-100"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-sm font-medium text-lab-muted">
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="focus-accent mt-1.5 h-11 w-full rounded-lg border border-lab-strong bg-lab-surface px-3 text-sm text-neutral-900 outline-none border-lab dark:text-neutral-100"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-sm font-medium text-lab-muted">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === 'register' ? 8 : 1}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter password'}
              className="focus-accent mt-1.5 h-11 w-full rounded-lg border border-lab-strong bg-lab-surface px-3 text-sm text-neutral-900 outline-none border-lab dark:text-neutral-100"
            />
          </div>

          {error && (
            <p className="text-sm text-red-700 dark:text-red-400" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="bg-accent h-11 w-full rounded-lg px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? 'Please wait...' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <p className="mt-4 text-xs leading-relaxed text-lab-subtle">
          Passwords are hashed on the server with scrypt and unique per-user salts. Guest sessions stay isolated in this browser until you sign in.
        </p>
      </div>
    </div>
  );
}
