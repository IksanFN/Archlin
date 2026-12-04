import { z } from 'zod';

export const GOLDEN_CATEGORIES = ['exact', 'partial', 'typo', 'synonym', 'cross_language', 'context'] as const;
export const GOLDEN_SPACES = ['Kerja', 'Bisnis', 'Pribadi'] as const;
export const GOLDEN_NOTE_TYPES = ['runbook', 'business_info', 'work_log', 'quick_note', 'reference'] as const;

export const goldenNoteSchema = z.strictObject({
  id: z.string().min(1),
  space: z.enum(GOLDEN_SPACES),
  type: z.enum(GOLDEN_NOTE_TYPES),
  title: z.string().trim().min(1).max(500),
  aliases: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  summary: z.string().max(1000).optional(),
  whenToUse: z.string().max(1000).optional(),
  source: z.string().max(500).optional(),
  properties: z.record(z.string(), z.string()).optional(),
  // Paragraphs are separated by a blank line.
  body: z.string(),
});

const goldenQuerySchema = z.strictObject({
  q: z.string().min(1).max(200),
  category: z.enum(GOLDEN_CATEGORIES),
  split: z.enum(['tuning', 'heldout']),
  target: z.string().min(1),
});

// The private file lives only on the owner's machine, so a typo in it must fail loudly instead of skewing the report.
export const goldenFileSchema = z.strictObject({
  notes: z.array(goldenNoteSchema).min(1),
  queries: z.array(goldenQuerySchema).min(1),
});

export type GoldenCategory = (typeof GOLDEN_CATEGORIES)[number];
export type GoldenNote = z.infer<typeof goldenNoteSchema>;
export type GoldenQuery = z.infer<typeof goldenQuerySchema>;
