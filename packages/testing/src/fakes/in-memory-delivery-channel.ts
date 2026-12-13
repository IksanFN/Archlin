import type { DeliveryChannelId } from '@archlin/platform/contracts';
import type { DeliveryChannel, DeliveryMessage, DeliveryResult, DeliveryTarget } from '@archlin/platform/server';

export interface InMemoryDeliveryChannel extends DeliveryChannel {
  readonly sent: readonly { target: DeliveryTarget; message: DeliveryMessage }[];
  // Results to hand out in order before falling back to sent.
  script(...results: DeliveryResult[]): void;
}

export function createInMemoryDeliveryChannel(id: DeliveryChannelId): InMemoryDeliveryChannel {
  const sent: { target: DeliveryTarget; message: DeliveryMessage }[] = [];
  const scripted: DeliveryResult[] = [];
  return {
    id,
    sent,
    script: (...results) => {
      scripted.push(...results);
    },
    deliver: (target, message) => {
      sent.push({ target, message });
      return Promise.resolve(scripted.shift() ?? { status: 'sent' });
    },
  };
}
