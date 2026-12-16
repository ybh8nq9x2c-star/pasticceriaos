import { Skeleton, SkeletonRows } from '@/components/ui/Skeleton';

export function StockLoading() {
  return <div className="space-y-3" aria-busy="true">
    <div className="flex h-11 items-center justify-between"><Skeleton className="h-6 w-36" /><Skeleton className="h-4 w-24" /></div>
    <div className="rounded-xl border border-border bg-surface-2">
      <Skeleton className="h-11" />
      <SkeletonRows rows={6} cols={3} />
    </div>
  </div>;
}
