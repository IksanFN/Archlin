import { CAPTURE_TEXT_MAX_CHARS } from '@archlin/platform/contracts';
import type { SearchReason, SearchStrategyId } from '@archlin/platform/contracts';
import { z } from 'zod';
import { goldenNoteSchema } from './golden-schema';

const SPLITS = ['tuning', 'heldout'] as const;
type Split = (typeof SPLITS)[number];

// One real capture and the notes a person would expect beside it. An empty `related` means no note should be suggested.
const captureGoldenCaseSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string().min(1).max(CAPTURE_TEXT_MAX_CHARS),
  split: z.enum(SPLITS),
  related: z.array(z.string().min(1)),
  duplicateOf: z.string().min(1).nullable(),
});

// Lives only on the owner's machine (capture-golden.local.json), so a wrong reference fails instead of skewing the report.
export const captureGoldenFileSchema = z
  .strictObject({
    notes: z.array(goldenNoteSchema).min(1),
    captures: z.array(captureGoldenCaseSchema).min(1),
  })
  .superRefine((file, ctx) => {
    const noteIds = new Set(file.notes.map((n) => n.id));
    if (noteIds.size !== file.notes.length) ctx.addIssue({ code: 'custom', path: ['notes'], message: 'note ids repeat' });
    const captureIds = new Set<string>();
    file.captures.forEach((capture, index) => {
      if (captureIds.has(capture.id)) ctx.addIssue({ code: 'custom', path: ['captures', index, 'id'], message: 'id repeats' });
      captureIds.add(capture.id);
      for (const id of capture.related) {
        if (!noteIds.has(id)) ctx.addIssue({ code: 'custom', path: ['captures', index, 'related'], message: `no note ${id}` });
      }
      if (capture.duplicateOf !== null && !capture.related.includes(capture.duplicateOf)) {
        ctx.addIssue({ code: 'custom', path: ['captures', index, 'duplicateOf'], message: 'a duplicate is also related' });
      }
    });
  });

export type CaptureGoldenFile = z.infer<typeof captureGoldenFileSchema>;
export type CaptureGoldenCase = z.infer<typeof captureGoldenCaseSchema>;

export interface CaptureGoldenOutcome {
  id: string;
  split: Split;
  related: readonly string[];
  duplicateOf: string | null;
  shown: readonly { noteId: string | undefined; reasons: readonly SearchReason[] }[];
  possibleDuplicate: string | null;
  degraded: readonly SearchStrategyId[];
}

export interface CaptureGoldenScore {
  captures: number;
  relatedExpected: number;
  relatedFound: number;
  shown: number;
  shownExpected: number;
  // Shown, not expected, and found by the semantic strategy alone: the noise a higher floor would remove.
  semanticOnlyNoise: number;
  shownForNoAnswer: number;
  duplicatesExpected: number;
  duplicatesFlagged: number;
  wrongDuplicates: number;
  degradedCaptures: number;
}

function score(outcomes: readonly CaptureGoldenOutcome[]): CaptureGoldenScore {
  const total: CaptureGoldenScore = {
    captures: outcomes.length,
    relatedExpected: 0,
    relatedFound: 0,
    shown: 0,
    shownExpected: 0,
    semanticOnlyNoise: 0,
    shownForNoAnswer: 0,
    duplicatesExpected: 0,
    duplicatesFlagged: 0,
    wrongDuplicates: 0,
    degradedCaptures: 0,
  };
  for (const outcome of outcomes) {
    const shownIds = outcome.shown.map((hit) => hit.noteId);
    const expected = (id: string | undefined) => id !== undefined && outcome.related.includes(id);
    total.relatedExpected += outcome.related.length;
    total.relatedFound += outcome.related.filter((id) => shownIds.includes(id)).length;
    total.shown += outcome.shown.length;
    total.shownExpected += outcome.shown.filter((hit) => expected(hit.noteId)).length;
    total.semanticOnlyNoise += outcome.shown.filter(
      (hit) => !expected(hit.noteId) && hit.reasons.length === 1 && hit.reasons[0] === 'semantic',
    ).length;
    if (outcome.related.length === 0) total.shownForNoAnswer += outcome.shown.length;
    if (outcome.duplicateOf !== null) total.duplicatesExpected += 1;
    if (outcome.duplicateOf !== null && outcome.possibleDuplicate === outcome.duplicateOf) total.duplicatesFlagged += 1;
    if (outcome.possibleDuplicate !== null && outcome.possibleDuplicate !== outcome.duplicateOf) total.wrongDuplicates += 1;
    if (outcome.degraded.length > 0) total.degradedCaptures += 1;
  }
  return total;
}

// No pass mark: the rule for semantic-only suggestions is chosen on tuning and checked on held-out once real data exists.
export function scoreCaptureGolden(outcomes: readonly CaptureGoldenOutcome[]): Record<Split, CaptureGoldenScore> {
  return {
    tuning: score(outcomes.filter((o) => o.split === 'tuning')),
    heldout: score(outcomes.filter((o) => o.split === 'heldout')),
  };
}
