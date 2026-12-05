import { PencilSimpleIcon } from '@phosphor-icons/react/ssr';
import { messages } from '~/i18n/id';
import { useQuickNote } from './quick-note-provider';

// The phone's way into Catat cepat. The shell places it above the bottom edge and hides it from the nav breakpoint up.
export function CaptureFab() {
  const { open } = useQuickNote();
  return (
    <button
      type="button"
      aria-label={messages.capture.quickNote.label}
      onClick={open}
      className="flex size-14 items-center justify-center rounded-pill bg-inverse text-inverse-fg shadow-overlay transition-[background-color,scale] duration-[120ms] ease-out hover:bg-inverse-hover active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100"
    >
      <PencilSimpleIcon aria-hidden="true" size={24} />
    </button>
  );
}
