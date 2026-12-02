import { FileIcon, FileTextIcon, PaperclipIcon } from '@phosphor-icons/react/ssr';

interface KindIconProps {
  kind: string;
  size?: number;
  className?: string;
}

export function KindIcon({ kind, size = 16, className }: KindIconProps) {
  if (kind === 'kb.page') return <FileTextIcon aria-hidden="true" size={size} className={className} />;
  if (kind === 'kb.attachment') return <PaperclipIcon aria-hidden="true" size={size} className={className} />;
  return <FileIcon aria-hidden="true" size={size} className={className} />;
}
