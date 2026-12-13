import { cn } from '@archlin/ui/lib/utils';
import { messages } from '~/i18n/id';
import { progressSegments } from '~/lib/briefing-view';

export function ProgressStrip({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  const { segments, filled } = progressSegments(done, total);
  return (
    <div
      role="progressbar"
      aria-label={messages.today.progress(done, total)}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      className="mt-3 flex gap-1"
    >
      {Array.from({ length: segments }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          className={cn(
            'h-[3px] min-w-0 flex-1 rounded-pill transition-colors duration-200 ease-out',
            index < filled ? 'bg-fg-secondary' : 'bg-line-subtle',
          )}
        />
      ))}
    </div>
  );
}
