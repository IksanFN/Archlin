import { z } from 'zod';

const KEY = 'archlin.quickNote.draft';

const draftSchema = z.strictObject({ captureId: z.uuid(), text: z.string(), source: z.string(), url: z.string() });

export type QuickNoteDraft = z.infer<typeof draftSchema>;

// Per tab: a note only has to survive the trip through the sign-in screen after its session ended.
export function keepQuickNoteDraft(draft: QuickNoteDraft): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // Without storage the sign-in screen still opens; there is nowhere else to keep the note.
  }
}

export function readQuickNoteDraft(): QuickNoteDraft | null {
  try {
    const parsed = draftSchema.safeParse(JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null'));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function dropQuickNoteDraft(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored if storage refuses access.
  }
}
