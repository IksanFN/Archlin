import { createHash } from 'node:crypto';
import type { CaptureSourceAdapter } from '../../contracts';

// The source label is left out: it is editable after the capture, so a retry may carry a different one.
export function captureFingerprint(input: {
  sourceAdapter: CaptureSourceAdapter;
  text: string;
  url: string | null;
  files: readonly { sha256: string; filename: string }[];
}): string {
  const identity = [input.sourceAdapter, input.text, input.url, input.files.map((file) => [file.sha256, file.filename])];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
