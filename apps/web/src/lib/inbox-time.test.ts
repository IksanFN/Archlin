import { describe, expect, it } from 'vitest';
import { firstMessageMeta, formatSentDateTime, formatSentTime, messageBody } from './inbox-time';

const whatsapp = (messages: { sender: string; sentAt: string | null; text: string }[]) => ({ format: 'whatsapp' as const, messages });

describe('copied chat messages', () => {
  it('reads sender and time from the first WhatsApp message only', () => {
    expect(
      firstMessageMeta(
        whatsapp([
          { sender: 'Rudi', sentAt: '2026-12-04T14:05', text: 'x' },
          { sender: 'Sari', sentAt: '2026-12-04T14:06', text: 'y' },
        ]),
      ),
    ).toEqual({ sender: 'Rudi', sentAt: '2026-12-04T14:05' });
    expect(firstMessageMeta({ format: 'plain' })).toBeNull();
    expect(firstMessageMeta(whatsapp([]))).toBeNull();
  });

  it('shows one message without its prefix and several messages as copied', () => {
    const raw = '[04/12/26 14.05] Rudi: Pindah VPN';
    expect(messageBody(raw, whatsapp([{ sender: 'Rudi', sentAt: null, text: 'Pindah VPN' }]))).toBe('Pindah VPN');
    const two = `${raw}\n[04/12/26 14.06] Sari: Oke`;
    expect(
      messageBody(two, whatsapp([
        { sender: 'Rudi', sentAt: null, text: 'Pindah VPN' },
        { sender: 'Sari', sentAt: null, text: 'Oke' },
      ])),
    ).toBe(two);
    expect(messageBody('biasa', { format: 'plain' })).toBe('biasa');
  });

  it('prints the phone time as written, without moving it between zones', () => {
    expect(formatSentTime('2026-12-04T14:05')).toBe('14.05');
    expect(formatSentDateTime('2026-11-02T21:14')).toBe('2/11/26 21.14');
  });
});
