import { Card } from '@/components/ui/Card';
import { Skeleton, SkeletonRows } from '@/components/ui/Skeleton';

export default function LoadingMovements() {
  return (
    <div role="status" aria-label="Caricamento dei movimenti" className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6 lg:p-8">
      <Skeleton className="h-5 w-28" />
      <div className="flex flex-col justify-between gap-3 md:flex-row">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-11 md:w-72" />
      </div>
      <Skeleton className="h-11 w-full" />
      <Card>
        <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-4">
          {[0, 1, 2, 3].map(key => <Skeleton key={key} className="h-11" />)}
        </div>
        <SkeletonRows rows={8} cols={4} />
      </Card>
    </div>
  );
}
