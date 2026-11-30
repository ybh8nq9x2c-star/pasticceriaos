import type { ReactNode } from 'react';

export function DetailDisclosure({
  label, children, testId,
}: {
  label: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <details data-testid={testId} className="rounded-2xl border border-border bg-surface-2">
      <summary className="min-h-[44px] break-words rounded-xl px-4 py-2.5 text-sm font-semibold text-primary hover:bg-surface-offset">
        {label}
      </summary>
      <div className="space-y-4 border-t border-divider p-4">{children}</div>
    </details>
  );
}
