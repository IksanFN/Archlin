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

// Only the type itself counts: parameters such as charset and letter case vary between clients for the same file.
function essenceOf(declared: string | null): string | null {
  const essence = declared?.split(';')[0]?.trim().toLowerCase();
  return essence === undefined || essence === '' ? null : essence;
}

// What a file is comes from its bytes. The type the client declared only breaks the tie for plain text, which has no
// signature; anything else unknown (SVG and HTML included) is opaque bytes.
export async function sniffMime(input: { head: Uint8Array; declaredMime: string | null }): Promise<string> {
  const detected = await fileTypeFromBuffer(input.head);
  if (detected !== undefined) return detected.mime;
  const declared = essenceOf(input.declaredMime);
  if (declared !== null && TEXT_MIMES.includes(declared) && isUtf8Text(input.head)) return declared;
  return OCTET_STREAM;
}
