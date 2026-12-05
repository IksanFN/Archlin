import { ARCHLIN_MARK, ARCHLIN_MARK_TIGHT_VIEW_BOX } from '../lib/archlin-mark';

export function ArchlinMark({ className, title }: { className?: string; title?: string }) {
  return (
    <svg
      viewBox={ARCHLIN_MARK_TIGHT_VIEW_BOX}
      fill="currentColor"
      className={className}
      role={title === undefined ? undefined : 'img'}
      aria-hidden={title === undefined ? true : undefined}
      focusable="false"
    >
      {title === undefined ? null : <title>{title}</title>}
      {ARCHLIN_MARK.paths.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}
