import { describe, expect, it } from 'vitest';
import { captureGoldenFileSchema, scoreCaptureGolden } from './capture-golden';
import type { CaptureGoldenOutcome } from './capture-golden';

const note = (id: string) => ({ id, space: 'Kerja', type: 'runbook', title: `Catatan ${id}`, body: 'isi' });

describe('captureGoldenFileSchema', () => {
  const valid = {
    notes: [note('n1'), note('n2')],
    captures: [
      { id: 'c1', text: 'server mati', split: 'tuning', related: ['n1'], duplicateOf: 'n1' },
      { id: 'c2', text: 'tidak ada kaitannya', split: 'heldout', related: [], duplicateOf: null },
    ],
  };

  it('accepts captures that point at notes in the file', () => {
    expect(captureGoldenFileSchema.parse(valid).captures).toHaveLength(2);
  });

  it.each([
    ['a related note that is not in the file', { related: ['n9'] }],
    ['a duplicate that is not among the related notes', { related: ['n2'], duplicateOf: 'n1' }],
    ['a capture id used twice', { id: 'c2' }],
  ])('refuses %s', (_case, patch) => {
    const [first, second] = valid.captures;
    expect(() => captureGoldenFileSchema.parse({ ...valid, captures: [{ ...first, ...patch }, second] })).toThrow();
  });
});

describe('scoreCaptureGolden', () => {
  const outcome = (patch: Partial<CaptureGoldenOutcome>): CaptureGoldenOutcome => ({
    id: 'c',
    split: 'tuning',
    related: [],
    duplicateOf: null,
    shown: [],
    possibleDuplicate: null,
    degraded: [],
    ...patch,
  });

  it('counts found, shown, noise and duplicates per split', () => {
    const report = scoreCaptureGolden([
      outcome({
        related: ['n1', 'n2'],
        duplicateOf: 'n1',
        shown: [
          { noteId: 'n1', reasons: ['keyword', 'semantic'] },
          { noteId: 'n7', reasons: ['semantic'] },
          { noteId: 'n8', reasons: ['keyword'] },
        ],
        possibleDuplicate: 'n1',
      }),
      outcome({ shown: [{ noteId: 'n9', reasons: ['semantic'] }], possibleDuplicate: 'n9' }),
      outcome({ split: 'heldout', related: ['n3'], duplicateOf: 'n3', shown: [], degraded: ['semantic'] }),
    ]);

    expect(report.tuning).toEqual({
      captures: 2,
      relatedExpected: 2,
      relatedFound: 1,
      shown: 4,
      shownExpected: 1,
      semanticOnlyNoise: 2,
      shownForNoAnswer: 1,
      duplicatesExpected: 1,
      duplicatesFlagged: 1,
      wrongDuplicates: 1,
      degradedCaptures: 0,
    });
    expect(report.heldout).toMatchObject({ captures: 1, relatedExpected: 1, relatedFound: 0, duplicatesFlagged: 0, degradedCaptures: 1 });
  });
});
