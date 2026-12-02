import { describe, expect, it } from 'vitest';
import { deliveryRefInputSchema, embeddingRefInputSchema } from './index';

const EVENT_ID = '0192f0a4-5b6c-7d8e-9f01-23456789abcd';

describe('failure ref input schemas', () => {
  it('accepts a delivery ref with a handler id of the registry form', () => {
    expect(deliveryRefInputSchema.safeParse({ eventId: EVENT_ID, handlerId: 'kb.attachmentExtraction' }).success).toBe(true);
  });

  it('rejects a malformed handler id, a non-uuid event and unknown keys', () => {
    for (const handlerId of ['kb', 'KB.extract', 'kb.extract.more', 'kb.1extract', `kb.${'a'.repeat(49)}`]) {
      expect(deliveryRefInputSchema.safeParse({ eventId: EVENT_ID, handlerId }).success).toBe(false);
    }
    expect(deliveryRefInputSchema.safeParse({ eventId: 'not-a-uuid', handlerId: 'kb.extract' }).success).toBe(false);
    expect(deliveryRefInputSchema.safeParse({ eventId: EVENT_ID, handlerId: 'kb.extract', status: 'ready' }).success).toBe(false);
  });

  it('accepts only a uuid entity id for an embedding ref', () => {
    expect(embeddingRefInputSchema.safeParse({ entityId: EVENT_ID }).success).toBe(true);
    expect(embeddingRefInputSchema.safeParse({ entityId: '42' }).success).toBe(false);
    expect(embeddingRefInputSchema.safeParse({ entityId: EVENT_ID, ownerId: EVENT_ID }).success).toBe(false);
  });
});
