import { describe, expect, it } from 'vitest';
import { messages } from '../../i18n/id';
import { AppError } from '../../server/errors';
import { triageFieldError } from './triage-field-error';

const copy = messages.inbox.triage;
const appError = (code: string, status: number, details?: unknown) => new AppError({ code, message: code, status, details });
const invalid = (...paths: string[]) =>
  appError('invalid_capture_input', 422, { issues: paths.map((path) => ({ path, message: 'invalid' })) });

describe('triageFieldError', () => {
  it('puts each refused input on its own field', () => {
    expect(triageFieldError(invalid('title'))).toEqual({ field: 'title', message: messages.errors.invalidField });
    expect(triageFieldError(invalid('spaceId'))).toEqual({ field: 'spaceId', message: messages.errors.invalidField });
    expect(triageFieldError(invalid('parentId'))).toEqual({ field: 'parentId', message: messages.errors.invalidField });
    expect(triageFieldError(invalid('noteTypeId'))).toEqual({ field: 'noteTypeId', message: messages.errors.invalidField });
  });

  it('names the first field in form order when several are refused', () => {
    expect(triageFieldError(invalid('title', 'spaceId'))?.field).toBe('spaceId');
  });

  it('puts a space, parent or note type that changed elsewhere on its field', () => {
    expect(triageFieldError(appError('space_not_found', 404))).toEqual({ field: 'spaceId', message: copy.spaceGone });
    expect(triageFieldError(appError('space_archived', 409))).toEqual({ field: 'spaceId', message: copy.spaceArchived });
    expect(triageFieldError(appError('invalid_parent', 422))).toEqual({ field: 'parentId', message: copy.parentGone });
    expect(triageFieldError(appError('tree_too_deep', 422))).toEqual({ field: 'parentId', message: copy.parentTooDeep });
    expect(triageFieldError(appError('note_type_not_found', 404))).toEqual({ field: 'noteTypeId', message: copy.noteTypeGone });
  });

  it('leaves other failures to the form message', () => {
    expect(triageFieldError(appError('internal_error', 500))).toBeNull();
    expect(triageFieldError(new Error('network'))).toBeNull();
    expect(triageFieldError(invalid())).toBeNull();
  });
});
