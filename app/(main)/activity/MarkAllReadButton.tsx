'use client';

import { useNotices } from '@/components/shared/NoticeProvider';
import { CheckCheck } from 'lucide-react';

export function MarkAllReadButton({ unread }: { unread: number }) {
  const { stock, readAll, pending, error } = useNotices();
  if (!unread && !stock && !error) return null;
  return (
    <div className="flex items-center gap-2">
      {error && <span role="alert" className="text-xs text-danger">{error}</span>}
      <button
        type="button" onClick={() => readAll(unread)}
        disabled={pending}
        className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset disabled:opacity-60 whitespace-nowrap"
      >
        <CheckCheck size={16} aria-hidden="true" />
        {pending ? 'Un attimo…' : 'Leggi tutto'}
      </button>
    </div>
  );
}
