import { fileTypeFromBuffer } from 'file-type';

const OCTET_STREAM = 'application/octet-stream';
const TEXT_MIMES: readonly string[] = ['text/plain', 'text/markdown'];

// The head is cut at a byte count, so a multi-byte character may be split at its end; streaming mode waits for the rest
// instead of calling it invalid.
function isUtf8Text(head: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
    return true;
  } catch {
    return false;
  }
}

// What a file is comes from its bytes. The type the client declared only breaks the tie for plain text, which has no
// signature; anything else unknown (SVG and HTML included) is opaque bytes.
export async function sniffMime(input: { head: Uint8Array; declaredMime: string | null }): Promise<string> {
  const detected = await fileTypeFromBuffer(input.head);
  if (detected !== undefined) return detected.mime;
  if (input.declaredMime !== null && TEXT_MIMES.includes(input.declaredMime) && isUtf8Text(input.head)) {
    return input.declaredMime;
  }
  return OCTET_STREAM;
}
