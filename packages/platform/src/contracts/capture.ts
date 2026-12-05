import { CAPTURE_TARGET_ID_PATTERN } from '@archlin/kernel';
import { z } from 'zod';
import type { SearchHit, SearchStrategyId } from './search';

export const CAPTURE_TEXT_MAX_CHARS = 100_000;
export const CAPTURE_URL_MAX_CHARS = 2_048;
export const SOURCE_LABEL_MAX_CHARS = 120;
export const CAPTURE_MAX_FILES = 5;
// Aggregate request body of a capture, all files included (spec 13.4 K4).
export const CAPTURE_BODY_MAX_BYTES = 20_971_520;
export const INBOX_PAGE_SIZE = 50;
export const INBOX_PREVIEW_CHARS = 280;
export const INBOX_OFFSET_MAX = 5_000;
export const INBOX_AGING_DAYS = 7;
export const DISCARD_RETENTION_DAYS = 30;
export const SUGGESTION_TEXT_CHARS = 1_000;
export const SUGGESTION_LIMIT = 3;
export const SOURCE_LABEL_SUGGESTIONS = 10;
export { CAPTURE_TARGET_ID_PATTERN };

export type CaptureSourceAdapter = 'share' | 'quick' | 'api';
export type InboxStatus = 'new' | 'snoozed' | 'triaged' | 'discarded';
export type InboxTab = 'new' | 'snoozed' | 'discarded';

export interface ParsedMessage {
  sender: string;
  // 'YYYY-MM-DDTHH:mm' as written on the phone, without a zone; null when the copy carries an impossible date.
  sentAt: string | null;
  text: string;
}

export type ParsedCapture = { format: 'whatsapp'; messages: ParsedMessage[] } | { format: 'plain' };

export interface InboxFileView {
  id: string;
  filename: string;
  mime: string;
  size: number;
}

export interface InboxItemView {
  id: string;
  sourceAdapter: CaptureSourceAdapter;
  sourceLabel: string | null;
  rawText: string;
  url: string | null;
  parsed: ParsedCapture;
  status: InboxStatus;
  snoozedUntil: string | null;
  createdAt: string;
  discardedAt: string | null;
  triagedAt: string | null;
  resultEntityId: string | null;
  files: InboxFileView[];
}

export interface InboxCounts {
  new: number;
  snoozed: number;
  discarded: number;
}

// A list row: a page of fifty full captures could reach megabytes, so the whole text and its parse come from the item.
export interface InboxItemSummary extends Omit<InboxItemView, 'rawText' | 'parsed'> {
  preview: string;
  truncated: boolean;
}

export interface InboxPage {
  tab: InboxTab;
  items: InboxItemSummary[];
  counts: InboxCounts;
  hasMore: boolean;
}

export interface InboxBadge {
  count: number;
  aging: boolean;
}

export interface CaptureReceipt {
  inboxItemId: string;
  created: boolean;
}

export interface TriageResult {
  entityId: string;
  kind: string;
  spaceSlug: string;
  title: string;
}

export interface CaptureSuggestions {
  related: SearchHit[];
  possibleDuplicate: SearchHit | null;
  degraded: SearchStrategyId[];
}

export const captureUrlSchema = z.url({ protocol: /^https?$/ }).max(CAPTURE_URL_MAX_CHARS);

// Shape only: CaptureService owns the text, url and label rules, so the multipart share route answers the same codes.
export const quickCaptureInputSchema = z.strictObject({
  clientCaptureId: z.uuid(),
  text: z.string(),
  url: z.string().nullable(),
  sourceLabel: z.string().nullable(),
});

export const apiCaptureJsonSchema = z.strictObject({
  text: z.string().default(''),
  url: z.string().optional(),
  sourceLabel: z.string().optional(),
  clientCaptureId: z.uuid().optional(),
});

export const inboxItemIdInputSchema = z.strictObject({ inboxItemId: z.uuid() });
export const updateSourceInputSchema = z.strictObject({ inboxItemId: z.uuid(), sourceLabel: z.string().nullable() });
export const snoozeInputSchema = z.union([
  z.strictObject({ inboxItemId: z.uuid(), preset: z.enum(['tomorrow', 'next_monday']) }),
  z.strictObject({ inboxItemId: z.uuid(), date: z.iso.date() }),
]);
export const inboxListInputSchema = z.strictObject({
  tab: z.enum(['new', 'snoozed', 'discarded']),
  offset: z.int().min(0).max(INBOX_OFFSET_MAX).default(0),
  // Up to every page a reader can have loaded, so a reload after an action is one call.
  limit: z.int().min(1).max(INBOX_OFFSET_MAX + INBOX_PAGE_SIZE).default(INBOX_PAGE_SIZE),
});
export const triageInputSchema = z.strictObject({
  inboxItemId: z.uuid(),
  targetId: z.string().regex(CAPTURE_TARGET_ID_PATTERN),
  input: z.json(),
});

export type QuickCaptureInput = z.infer<typeof quickCaptureInputSchema>;
export type ApiCaptureJson = z.infer<typeof apiCaptureJsonSchema>;
export type InboxItemIdInput = z.infer<typeof inboxItemIdInputSchema>;
export type UpdateSourceInput = z.infer<typeof updateSourceInputSchema>;
export type SnoozeInput = z.infer<typeof snoozeInputSchema>;
export type InboxListInput = z.output<typeof inboxListInputSchema>;
export type TriageInput = z.infer<typeof triageInputSchema>;
