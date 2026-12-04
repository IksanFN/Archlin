export const ARCHLIN_MARK = {
  viewBox: '0 0 512 512',
  paths: [
    'M95.2 205.9 A38.2 38.2 0 0 1 117.8 171 L301.7 89.2 A20.8 20.8 0 0 1 330.9 108.1 L330.9 186.7 A5 5 0 0 1 328 191.2 L237.3 231.5 A19.9 19.9 0 0 0 225.5 249.7 L225.5 374.6 A9.1 9.1 0 0 0 238.3 383 L376.1 321.7 A14.1 14.1 0 0 0 384.4 308.8 L384.4 210.9 A11.6 11.6 0 0 0 368.1 200.3 L353.2 207 A2.5 2.5 0 0 1 349.8 204 L356.7 179.4 A2.5 2.5 0 0 1 358.1 177.8 L386.9 165 A21.2 21.2 0 0 1 416.8 184.4 L416.8 317.6 A28.2 28.2 0 0 1 400.1 343.4 L222.7 422.3 A20.8 20.8 0 0 1 193.5 403.3 L193.5 327.1 A2.5 2.5 0 0 0 190 324.8 L127.9 352.5 A23.2 23.2 0 0 1 95.2 331.2 Z',
  ],
} as const;

// The icon files keep the padded square; in the interface the mark fills the box it is given.
const TIGHT_VIEW_BOX = '92 84 328 344';

export function ArchlinMark({ className, title }: { className?: string; title?: string }) {
  return (
    <svg
      viewBox={TIGHT_VIEW_BOX}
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
