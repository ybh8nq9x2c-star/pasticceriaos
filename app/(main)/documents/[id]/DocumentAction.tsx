'use client';

import { useActionState } from 'react';
import { Archive, Check } from 'lucide-react';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { archiveDocumentAction, resolveAnomalyAction } from '@/modules/documents/actions';

export function DocumentAction({ mode, id }: { mode: 'archive' | 'resolve'; id: string }) {
  const archive = mode === 'archive';
  const action = archive ? archiveDocumentAction.bind(null, id) : resolveAnomalyAction;
  const [state, submit] = useActionState<ActionState, FormData>(action, IDLE_STATE);
  const Icon = archive ? Archive : Check;
  return (
    <form action={submit} className="space-y-1">
      {!archive && <input type="hidden" name="anomalyId" value={id} />}
      <SubmitButton pendingLabel={archive ? 'Archivio…' : 'Risolvo…'}
        className="min-h-11 rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-semibold text-ink transition-colors hover:bg-surface-offset max-sm:w-full">
        <Icon size={16} aria-hidden /> {archive ? 'Archivia documento' : 'Risolvi'}
      </SubmitButton>
      {state.status === 'error' && <p role="alert" className="text-sm text-danger">{state.error}</p>}
      {state.status === 'success' && <p role="status" className="text-sm text-success-strong">{state.message}</p>}
    </form>
  );
}
