import { toast } from '@archlin/ui/components/sonner';
import { useNavigate } from '@tanstack/react-router';
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useSpotlight } from '~/components/search/spotlight-provider';
import { messages } from '~/i18n/id';
import { notifyInboxChanged } from '~/lib/inbox-sync';
import { dropQuickNoteDraft, keepQuickNoteDraft, readQuickNoteDraft } from '~/lib/quick-note-draft';
import type { QuickNoteDraft } from '~/lib/quick-note-draft';
import { isQuickNoteShortcut } from '~/lib/quick-note-shortcut';
import { QuickNoteDialog } from './quick-note-dialog';

interface QuickNoteContextValue {
  open(): void;
  isOpen: boolean;
}

const QuickNoteContext = createContext<QuickNoteContextValue | null>(null);

export function QuickNoteProvider({ children }: { children: ReactNode }) {
  const [captureId, setCaptureId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const { close: closeSpotlight } = useSpotlight();

  const open = useCallback(() => {
    if (triggerRef.current === null && document.activeElement instanceof HTMLElement) {
      triggerRef.current = document.activeElement;
    }
    closeSpotlight();
    setCaptureId((current) => current ?? crypto.randomUUID());
  }, [closeSpotlight]);

  // Closing or saving ends the note, and with it any copy kept from an interrupted session.
  const close = useCallback(() => {
    dropQuickNoteDraft();
    setCaptureId(null);
  }, []);

  const onSaved = useCallback(() => {
    close();
    notifyInboxChanged();
    toast(messages.capture.quickNote.saved, {
      action: { label: messages.capture.quickNote.openInbox, onClick: () => void navigate({ to: '/inbox' }) },
    });
  }, [close, navigate]);

  const onSessionLost = useCallback(
    (draft: QuickNoteDraft) => {
      keepQuickNoteDraft(draft);
      setCaptureId(null);
      void navigate({ to: '/login' });
    },
    [navigate],
  );

  // Back from signing in, the interrupted note opens by itself so it cannot be forgotten.
  useEffect(() => {
    if (readQuickNoteDraft() === null) return;
    const frame = window.requestAnimationFrame(open);
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  // On window, so it also fires while the editor has focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isQuickNoteShortcut(event)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const value = useMemo<QuickNoteContextValue>(() => ({ open, isOpen: captureId !== null }), [open, captureId]);

  return (
    <QuickNoteContext value={value}>
      {children}
      <QuickNoteDialog captureId={captureId} triggerRef={triggerRef} onClose={close} onSaved={onSaved} onSessionLost={onSessionLost} />
    </QuickNoteContext>
  );
}

export function useQuickNote(): QuickNoteContextValue {
  const value = use(QuickNoteContext);
  if (value === null) throw new Error('useQuickNote needs a QuickNoteProvider above it');
  return value;
}
