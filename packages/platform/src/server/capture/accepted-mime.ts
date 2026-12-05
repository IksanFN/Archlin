const ACCEPTED: ReadonlySet<string> = new Set([
  'application/pdf',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

// Applied to the sniffed type, never the declared one. SVG is script-capable markup, so it is not an image here.
export function isAcceptedCaptureMime(mime: string): boolean {
  if (mime.startsWith('image/')) return mime !== 'image/svg+xml';
  return ACCEPTED.has(mime);
}
