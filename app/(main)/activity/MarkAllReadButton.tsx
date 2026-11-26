'use client';

import { useActionState } from 'react';
import { CheckCheck } from 'lucide-react';
import { markAllActivityReadAction } from '@/modules/activity/actions';
import { IDLE_STATE } from '@/lib/utils';

export function MarkAllReadButton() {
  const [state, action, pending] = useActionState(markAllActivityReadAction, IDLE_STATE);
  return (
    <form action={action} className="flex items-center gap-2">
      {state.status === 'error' && <span role="alert" className="text-xs text-danger">{state.error}</span>}
      <button
        type="submit"
        disabled={pending}
        className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-border text-sm font-semibold text-ink hover:bg-surface-offset disabled:opacity-60 whitespace-nowrap"
      >
        <CheckCheck size={16} aria-hidden="true" />
        {pending ? 'Un attimo…' : 'Segna tutto come letto'}
      </button>
    </form>
  );
}
