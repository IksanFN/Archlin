import type { DeliveryChannel, DeliveryMessage, DeliveryTarget } from '@archlin/platform/server';
import { beforeAll, describe, expect, it } from 'vitest';

export interface DeliveryChannelHarness {
  channel: DeliveryChannel;
  target: DeliveryTarget;
  // Makes the next delivery fail at the transport with this cause.
  failNext(cause: 'timeout' | 'network' | 'gone' | 'rejected'): void;
}

const MESSAGE: DeliveryMessage = {
  title: 'Tes',
  body: '1 catatan menunggu',
  url: '/',
  tag: 'test:contract',
  itemKey: 'test:contract',
  ttlSeconds: 300,
};

// Behaviour every delivery channel must share, so the dispatcher can trust a result without catching (spec 16.5).
export function deliveryChannelContract(name: string, setup: () => Promise<DeliveryChannelHarness>): void {
  describe(`DeliveryChannel contract: ${name}`, () => {
    let harness: DeliveryChannelHarness;

    beforeAll(async () => {
      harness = await setup();
    });

    it('returns sent for an accepted message', async () => {
      expect(await harness.channel.deliver(harness.target, MESSAGE)).toEqual({ status: 'sent' });
    });

    it('maps each transport failure to failed or gone and does not throw', async () => {
      for (const cause of ['timeout', 'network', 'gone', 'rejected'] as const) {
        harness.failNext(cause);
        const result = await harness.channel.deliver(harness.target, MESSAGE);
        expect(['failed', 'gone'], cause).toContain(result.status);
      }
    });
  });
}
