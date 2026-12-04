// =============================================================================
// <OrgBadge> — card compatta in fondo alla sidebar: iniziali org + nome +
// tipo workspace. Include l'uscita (sign out) come azione secondaria.
// =============================================================================

import { LogOut } from 'lucide-react';
import { signOutAction } from '@/modules/identity/actions';
import { Badge } from '@/components/ui/Badge';
import { cn } from '@/lib/utils';

export function OrgBadge({
  orgName,
  email,
  workspaceLabel,
  collapsed = false,
}: {
  orgName: string;
  email: string;
  workspaceLabel: string;
  /** true su tablet (sidebar icone-only): mostra solo iniziali + esci. */
  collapsed?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-center gap-2.5 rounded-lg p-2',
        collapsed && 'flex-col gap-2 p-2',
      )}
    >
      <span
        aria-hidden="true"
        className="flex items-center justify-center w-9 h-9 rounded-lg bg-primary-light text-ink text-sm font-bold shrink-0"
      >
        {(orgName.trim().charAt(0) || '?').toUpperCase()}
      </span>
      {!collapsed && (
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold text-ink break-words line-clamp-2" title={orgName}>
            {orgName}
          </span>
          <span className="flex items-center gap-1.5 mt-0.5">
            <Badge variant="primary" size="sm">{workspaceLabel}</Badge>
          </span>
          <span className="block text-xs text-ink-muted truncate mt-1" title={email}>
            {email}
          </span>
        </span>
      )}
      <form action={signOutAction} className={cn(!collapsed && 'self-start')}>
        <button
          type="submit"
          aria-label="Esci dall'account"
          title="Esci"
          className="inline-flex items-center justify-center w-10 h-10 coarse:w-11 coarse:h-11 rounded-lg text-ink-muted hover:text-danger hover:bg-danger-light transition-colors"
        >
          <LogOut size={16} aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
