import { sniffMime } from '@archlin/platform/server';
import { attachmentKindOf, DOCX_MIME, PDF_MIME } from '../shared/attachment-kind';
import type { AttachmentKind } from '../shared/attachment-kind';

export interface FileClassification {
  mime: string;
  kind: AttachmentKind;
  extractable: boolean;
}

// Types whose text the worker can extract.
const EXTRACTABLE_MIMES: ReadonlySet<string> = new Set([PDF_MIME, DOCX_MIME, 'text/plain', 'text/markdown']);

export function classifyMime(mime: string): FileClassification {
  return { mime, kind: attachmentKindOf(mime), extractable: EXTRACTABLE_MIMES.has(mime) };
}

export async function classifyFile(input: { head: Uint8Array; declaredMime: string | null }): Promise<FileClassification> {
  return classifyMime(await sniffMime(input));
}
