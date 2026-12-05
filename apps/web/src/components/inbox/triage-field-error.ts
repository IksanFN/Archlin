import { messages } from '../../i18n/id';
import { AppError } from '../../server/errors';

export type TriageField = 'spaceId' | 'parentId' | 'noteTypeId' | 'title';

export interface TriageFieldError {
  field: TriageField;
  message: string;
}

const FORM_ORDER: readonly TriageField[] = ['spaceId', 'parentId', 'noteTypeId', 'title'];

// The space, parent and note type are picked from lists that another tab can change before the triage lands.
const CHANGED_ELSEWHERE: Readonly<Record<string, TriageFieldError>> = {
  space_not_found: { field: 'spaceId', message: messages.inbox.triage.spaceGone },
  space_archived: { field: 'spaceId', message: messages.inbox.triage.spaceArchived },
  invalid_parent: { field: 'parentId', message: messages.inbox.triage.parentGone },
  tree_too_deep: { field: 'parentId', message: messages.inbox.triage.parentTooDeep },
  note_type_not_found: { field: 'noteTypeId', message: messages.inbox.triage.noteTypeGone },
};

function refusedPaths(details: unknown): string[] {
  if (typeof details !== 'object' || details === null || !('issues' in details) || !Array.isArray(details.issues)) return [];
  return details.issues.flatMap((issue: unknown) =>
    typeof issue === 'object' && issue !== null && 'path' in issue && typeof issue.path === 'string' ? [issue.path] : [],
  );
}

export function triageFieldError(error: unknown): TriageFieldError | null {
  if (!(error instanceof AppError)) return null;
  if (error.code === 'invalid_capture_input') {
    const paths = refusedPaths(error.details);
    const field = FORM_ORDER.find((name) => paths.includes(name));
    return field === undefined ? null : { field, message: messages.errors.invalidField };
  }
  return CHANGED_ELSEWHERE[error.code] ?? null;
}
