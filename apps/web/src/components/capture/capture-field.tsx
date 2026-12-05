import { Kbd } from '@archlin/ui/components/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@archlin/ui/components/tooltip';
import { ShellContext } from '@archlin/ui/shell/sidebar';
import { PencilSimpleLineIcon } from '@phosphor-icons/react/ssr';
import { use } from 'react';
import { messages } from '~/i18n/id';
import { useIsMac } from '~/lib/platform';
import { useQuickNote } from './quick-note-provider';

// The sidebar's way into Catat cepat; the phone drawer leaves it out because the floating button is already there.
export function CaptureField() {
  const { variant } = use(ShellContext);
  const { open } = useQuickNote();
  const isMac = useIsMac();
  if (variant === 'drawer') return null;
  const copy = messages.capture.quickNote;

  if (variant === 'rail') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={copy.label}
            onClick={open}
            className="flex h-11 w-full items-center justify-center rounded-md border border-line-subtle bg-overlay text-fg-muted transition-colors duration-[120ms] ease-out hover:bg-surface-hover hover:text-fg"
          >
            <PencilSimpleLineIcon aria-hidden="true" size={18} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{copy.label}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <button
      type="button"
      onClick={open}
      aria-keyshortcuts={isMac ? 'Meta+Alt+N' : 'Control+Alt+N'}
      className="flex h-11 w-full items-center gap-3 rounded-md border border-line-subtle bg-overlay pr-2.5 pl-[14px] text-left text-ui text-fg-secondary transition-colors duration-[120ms] ease-out hover:bg-surface-hover hover:text-fg"
    >
      <PencilSimpleLineIcon aria-hidden="true" size={18} className="shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1 truncate">{copy.label}</span>
      <Kbd aria-hidden="true" className="text-fg-secondary">
        {isMac ? copy.shortcutMac : copy.shortcutWindows}
      </Kbd>
    </button>
  );
}
