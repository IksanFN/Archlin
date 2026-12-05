import type { PayloadSchema } from './events';
import { CAPTURE_TARGET_ID_PATTERN, RegistryError } from './module';

export { CAPTURE_TARGET_ID_PATTERN };
import type { WriteTx } from './uow';

export interface CaptureFile {
  readonly id: string;
  readonly blobSha256: string;
  readonly filename: string;
  readonly mime: string;
  readonly size: number;
}

export interface CaptureItem {
  readonly id: string;
  readonly sourceLabel: string | null;
  readonly rawText: string;
  readonly url: string | null;
  readonly createdAt: Date;
  // The owner's IANA zone, so a target can date content without reading platform tables.
  readonly timeZone: string;
  readonly files: readonly CaptureFile[];
}

export interface CaptureResult {
  readonly entityId: string;
}

export interface CaptureTarget<TInput = unknown> {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly inputSchema: PayloadSchema<TInput>;
  // Method syntax keeps the parameter bivariant, so a target for a concrete input fits CaptureTarget<unknown>.
  commit(item: CaptureItem, input: TInput, tx: WriteTx): Promise<CaptureResult>;
}

export interface CaptureTargetRegistry {
  // Registration order.
  readonly ids: readonly string[];
  get(id: string): CaptureTarget | undefined;
}

export function defineCaptureTarget<TInput>(target: CaptureTarget<TInput>): CaptureTarget<TInput> {
  return target;
}

function isOwnedTargetId(id: string, moduleIds: readonly string[]): boolean {
  return CAPTURE_TARGET_ID_PATTERN.test(id) && moduleIds.includes(id.slice(0, id.indexOf('.')));
}

// Any failure throws, so the app does not start with a target outside its module's namespace.
export function buildCaptureTargets(moduleIds: readonly string[], targets: readonly CaptureTarget[]): CaptureTargetRegistry {
  const byId = new Map<string, CaptureTarget>();
  for (const target of targets) {
    if (!isOwnedTargetId(target.id, moduleIds)) {
      throw new RegistryError(
        'invalid_capture_target',
        `Capture target id "${target.id}" must be "<registered module id>.<name>" matching ${CAPTURE_TARGET_ID_PATTERN}.`,
      );
    }
    if (byId.has(target.id)) {
      throw new RegistryError('duplicate_capture_target', `Capture target "${target.id}" is registered twice.`);
    }
    byId.set(target.id, target);
  }
  return Object.freeze({
    ids: Object.freeze([...byId.keys()]),
    get: (id: string) => byId.get(id),
  });
}
