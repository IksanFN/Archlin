import { cn } from '../lib/utils';

interface SectionLabelProps {
  children: string;
  count?: number;
  className?: string;
}

function SectionLabel({ children, count, className }: SectionLabelProps) {
  return (
    <p className={cn('flex items-baseline justify-between px-[14px] pt-7 pb-2.5 text-micro font-medium text-fg-muted', className)}>
      <span>{children}</span>
      {count === undefined ? null : <span className="font-mono">{count}</span>}
    </p>
  );
}

export { SectionLabel };
