import type { InboxFileView } from '@archlin/platform/contracts';
import { FileDocIcon, FileIcon, FilePdfIcon, FileTextIcon } from '@phosphor-icons/react/ssr';
import { messages } from '~/i18n/id';
import { formatBytes } from '~/lib/format-bytes';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function kindOf(mime: string) {
  const { kinds } = messages.capture.files;
  if (mime.startsWith('image/')) return { label: kinds.image, icon: FileIcon, image: true };
  if (mime === 'application/pdf') return { label: kinds.pdf, icon: FilePdfIcon, image: false };
  if (mime === DOCX_MIME) return { label: kinds.docx, icon: FileDocIcon, image: false };
  if (mime.startsWith('text/')) return { label: kinds.text, icon: FileTextIcon, image: false };
  return { label: kinds.other, icon: FileIcon, image: false };
}

export function InboxFileList({ files }: { files: readonly InboxFileView[] }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label={messages.capture.files.label} className="flex min-w-0 flex-col gap-2">
      {files.map((file) => {
        const kind = kindOf(file.mime);
        const href = `/files/inbox/${file.id}`;
        return (
          <li key={file.id} className="min-w-0">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-16 items-center gap-3 rounded-md border border-line-subtle bg-overlay p-2 transition-colors duration-[120ms] ease-out hover:bg-surface-hover"
            >
              <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-surface">
                {kind.image ? (
                  <img src={href} alt="" width={48} height={48} loading="lazy" className="size-12 object-cover" />
                ) : (
                  <kind.icon aria-hidden="true" size={20} className="text-fg-secondary" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-small font-medium text-fg" title={file.filename}>
                  {file.filename}
                </span>
                <span className="block font-mono text-micro text-fg-secondary uppercase">
                  {kind.label} · {formatBytes(file.size)}
                </span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
