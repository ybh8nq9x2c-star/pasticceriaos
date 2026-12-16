import { Card } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/Skeleton';

export default function LoadingMovement() {
  return (
    <div role="status" aria-label="Caricamento del modulo" className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6 lg:p-8">
      <Skeleton className="h-5 w-28" />
      <Skeleton className="h-8 w-2/3" />
      <Card className="space-y-5 p-4 sm:p-5">
        <Skeleton className="h-6 w-40" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
        <Skeleton className="h-16" />
        <Skeleton className="h-24" />
        <Skeleton className="ml-auto h-11 w-2/3 sm:w-48" />
      </Card>
    </div>
  );
}
