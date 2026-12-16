import type { RelatedSeverity } from '@archlin/kernel';
import { z } from 'zod';
import type { BriefingEntityView } from './resurfacing';
import { exceedsCodePoints } from './text';

export const TRIGGER_TYPES = ['entity', 'tag', 'space', 'keyword'] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

export const CONTEXT_TRIGGERS_PER_ENTITY_MAX = 20;
export const KEYWORD_MIN_CHARS = 2;
export const KEYWORD_MAX_CHARS = 100;
export const TRIGGER_MESSAGE_MAX_CHARS = 200;
export const CONTEXT_SOURCE_TIMEOUT_MS = 500;
export const CONTEXT_PANEL_LIMIT = 10;
export const CONTEXT_WARNINGS_LIMIT = 5;
export const SIMILAR_LIMIT = 5;
// The source behind the warning banners; a screen says when it did not answer.
export const EXPLICIT_TRIGGER_SOURCE_ID = 'platform.explicitTrigger';

// A keyword is one line of text; Postgres also refuses NUL, in a keyword or a message.
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export const addTriggerInputSchema = z
  .strictObject({
    entityId: z.uuid(),
    type: z.enum(TRIGGER_TYPES),
    value: z.string().trim().min(1).max(KEYWORD_MAX_CHARS),
    severity: z.enum(['info', 'warning']),
    message: z
      .string()
      .trim()
      .min(1)
      .max(TRIGGER_MESSAGE_MAX_CHARS)
      .refine((value) => !value.includes('\u0000'), 'invalid_message')
      .nullable(),
  })
  .superRefine(({ type, value }, ctx) => {
    const valid =
      type === 'keyword'
        ? exceedsCodePoints(value, KEYWORD_MIN_CHARS - 1) && !NOT_ONE_LINE.test(value)
        : z.uuid().safeParse(value).success;
    if (!valid) ctx.addIssue({ code: 'custom', path: ['value'], message: 'invalid_trigger_value' });
  });
export type AddTriggerInput = z.infer<typeof addTriggerInputSchema>;

export const triggerIdInputSchema = z.strictObject({ triggerId: z.uuid() });

export interface ContextTriggerView {
  id: string;
  type: TriggerType;
  value: string;
  // The current name of the tag, space or page; null for a keyword or a target that is gone.
  valueLabel: string | null;
  severity: RelatedSeverity;
  message: string | null;
  createdAt: string;
}

export const contextPanelInputSchema = z.strictObject({ entityId: z.uuid() });
export const inboxContextInputSchema = z.strictObject({ inboxItemId: z.uuid() });

export interface ContextEntry {
  entity: BriefingEntityView;
  reasons: string[];
  score: number;
  severity: RelatedSeverity;
  message: string | null;
}

export interface ContextPanel {
  warnings: ContextEntry[];
  related: ContextEntry[];
  // Ids of the sources that failed or ran out of time.
  degraded: string[];
}
