import {
  Code2,
  Cpu,
  FileText,
  GitBranch,
  Globe,
  ListChecks,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  Plug,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import type { UserProfile, WorkspaceId } from '../types.ts';

export const WORKSPACE_NAV: Array<{
  id: WorkspaceId;
  label: string;
  group: 'main' | 'workspace' | 'system';
  icon: typeof MessageSquare;
}> = [
  { id: 'chat', label: 'Assistant', group: 'main', icon: MessageSquare },
  { id: 'tasks', label: 'Tasks & Device', group: 'main', icon: ListChecks },
  { id: 'documents', label: 'Documents', group: 'workspace', icon: FileText },
  { id: 'studio', label: 'Studio', group: 'workspace', icon: Sparkles },
  { id: 'research', label: 'Research', group: 'workspace', icon: Globe },
  { id: 'projects', label: 'Project Build', group: 'workspace', icon: Code2 },
  { id: 'plugins', label: 'Plugins', group: 'workspace', icon: Plug },
  { id: 'self-build', label: 'Self-Build', group: 'workspace', icon: GitBranch },
  { id: 'registry', label: 'Models & Status', group: 'system', icon: Cpu },
  { id: 'settings', label: 'Settings', group: 'system', icon: Settings },
];

interface SidebarProps {
  active: WorkspaceId;
  onSelect: (id: WorkspaceId) => void;
  user: UserProfile;
  assistantName: string;
  activeTaskCount: number;
  desktopOpen: boolean;
  onToggleDesktop: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

function SidebarContent({
  active,
  onSelect,
  user,
  assistantName,
  activeTaskCount,
  onCloseAction,
  isMobile,
  onOpenAuth,
  onLogout,
}: {
  active: WorkspaceId;
  onSelect: (id: WorkspaceId) => void;
  user: UserProfile;
  assistantName: string;
  activeTaskCount: number;
  onCloseAction: () => void;
  isMobile: boolean;
  onOpenAuth: () => void;
  onLogout: () => void;
}) {
  const mainItems = WORKSPACE_NAV.filter((i) => i.group === 'main');
  const workspaceItems = WORKSPACE_NAV.filter((i) => i.group === 'workspace');
  const systemItems = WORKSPACE_NAV.filter((i) => i.group === 'system');

  const renderGroup = (label: string, items: typeof WORKSPACE_NAV) => (
    <div className="space-y-1">
      <p className="px-3 pb-1 text-[11px] font-medium text-lab-subtle">
        {label}
      </p>
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = active === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              onSelect(item.id);
              if (isMobile) onCloseAction();
            }}
            className={`flex h-10 w-full items-center justify-between rounded-lg px-3 text-sm font-medium transition-colors whitespace-nowrap ${
 isActive
 ? 'bg-accent-soft text-accent'
 : 'text-lab-muted hover-lab hover:text-lab'
 }`}
          >
            <span className="flex items-center gap-3 min-w-0">
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </span>
            {item.id === 'tasks' && activeTaskCount > 0 && (
              <span className="font-mono text-xs tabular-nums text-accent">
                {activeTaskCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="flex h-full flex-col bg-lab-shell">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-lab px-4">
        <button
          type="button"
          onClick={() => {
            onSelect('chat');
            if (isMobile) onCloseAction();
          }}
          className="font-display text-xl font-extrabold tracking-tight brand-gradient-text whitespace-nowrap shrink-0"
        >
          {assistantName}
        </button>
        <button
          type="button"
          onClick={onCloseAction}
          aria-label={isMobile ? 'Close navigation menu' : 'Collapse sidebar'}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-lab-subtle hover-lab hover:text-lab"
        >
          {isMobile ? <X className="h-5 w-5" /> : <PanelLeftClose className="h-4 w-4" />}
        </button>
      </div>

      <nav
        className="flex-1 space-y-5 overflow-y-auto px-3 py-4"
        aria-label={`${assistantName} workspaces`}
      >
        {renderGroup('Core', mainItems)}
        {renderGroup('Workspaces', workspaceItems)}
        {renderGroup('System', systemItems)}
      </nav>

      <div className="border-t border-lab p-3">
        <div className="flex items-center gap-3 px-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold">
            {user.initials}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-lab">
              {user.displayName}
            </p>
            <p className="truncate text-xs text-lab-subtle">
              {user.isGuest ? 'Guest session' : user.email}
            </p>
          </div>
        </div>

        {user.isGuest ? (
          <button
            type="button"
            onClick={() => {
              onOpenAuth();
              if (isMobile) onCloseAction();
            }}
            className="mt-3 h-9 w-full rounded-lg border border-lab-strong bg-lab-surface px-3 text-xs font-medium text-lab transition-colors hover-lab"
          >
            Sign in or create account
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              onLogout();
              if (isMobile) onCloseAction();
            }}
            className="mt-3 flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-lab px-3 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function Sidebar({
  active,
  onSelect,
  user,
  assistantName,
  activeTaskCount,
  desktopOpen,
  onToggleDesktop,
  mobileOpen,
  onCloseMobile,
  onOpenAuth,
  onLogout,
}: SidebarProps) {
  return (
    <>
      {/* Persistent collapsible desktop sidebar */}
      {desktopOpen && (
        <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-lab">
          <SidebarContent
            active={active}
            onSelect={onSelect}
            user={user}
            assistantName={assistantName}
            activeTaskCount={activeTaskCount}
            onCloseAction={onToggleDesktop}
            isMobile={false}
            onOpenAuth={onOpenAuth}
            onLogout={onLogout}
          />
        </aside>
      )}

      {/* Mobile & tablet slide-over sidebar drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <button
            type="button"
            aria-label="Dismiss navigation menu"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/45 backdrop-blur-xs"
          />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-lab shadow-2xl">
            <SidebarContent
              active={active}
              onSelect={onSelect}
              user={user}
              assistantName={assistantName}
              activeTaskCount={activeTaskCount}
              onCloseAction={onCloseMobile}
              isMobile={true}
              onOpenAuth={onOpenAuth}
              onLogout={onLogout}
            />
          </aside>
        </div>
      )}
    </>
  );
}
