import { UnsupportedMediaTypeError, ValidationError } from '@archlin/kernel';
import { CAPTURE_MAX_FILES } from '@archlin/platform/contracts';
import { AppError, payloadTooLarge } from './errors';

export interface MultipartBody {
  fields: ReadonlyMap<string, string>;
  files: readonly File[];
}

export async function readMultipart(request: Request, maxBytes: number, fileField: string): Promise<MultipartBody> {
  const contentType = request.headers.get('content-type') ?? '';
  const essence = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (essence !== 'multipart/form-data') {
    throw new UnsupportedMediaTypeError('unsupported_content_type', 'Tipe konten tidak didukung');
  }

  const declaredHeader = request.headers.get('content-length');
  const declared = declaredHeader === null ? NaN : Number(declaredHeader);
  if (Number.isFinite(declared) && declared > maxBytes) throw payloadTooLarge();
  if (request.body === null) throw new ValidationError('invalid_multipart', 'Body multipart tidak valid');

  let total = 0;
  let exceeded = false;
  // Undici wraps stream errors in a TypeError, so track the size trip here to keep the 413 code intact.
  const limiter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        exceeded = true;
        controller.error(payloadTooLarge());
        return;
      }
      controller.enqueue(chunk);
    },
  });

  let formData: FormData;
  try {
    formData = await new Response(request.body.pipeThrough(limiter), {
      headers: { 'content-type': contentType },
    }).formData();
  } catch (err) {
    if (exceeded) throw payloadTooLarge();
    if (err instanceof AppError) throw err;
    throw new ValidationError('invalid_multipart', 'Body multipart tidak valid');
  }

  const fields = new Map<string, string>();
  const files: File[] = [];
  for (const [name, value] of formData.entries()) {
    if (typeof value === 'string') {
      fields.set(name, value);
    } else if (name === fileField) {
      files.push(value);
    }
  }
  if (files.length > CAPTURE_MAX_FILES) {
    throw new ValidationError('too_many_files', 'Terlalu banyak file');
  }
  return { fields, files };
}
