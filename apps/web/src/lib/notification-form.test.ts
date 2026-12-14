import type { NotificationScreen, NotificationSettings, PushDeviceView } from '@archlin/platform/contracts';
import { describe, expect, it } from 'vitest';
import {
  deliveryLine,
  endpointHash,
  formChanged,
  formFromSettings,
  inputFromForm,
  quietHint,
  lastSentLabel,
  quietSummary,
  testBlockedBy,
  webPushState,
} from './notification-form';

const settings: NotificationSettings = {
  timezone: 'Asia/Jakarta',
  digestTime: '07:30',
  quietStart: '22:00',
  quietEnd: '07:00',
  skipWeekends: false,
  channels: ['webpush'],
  emailTo: null,
};

const device: PushDeviceView = {
  id: 'd1',
  userAgent: 'Mozilla/5.0',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastSuccessAt: null,
  endpointHash: 'abc',
};

const screen = (extra: Partial<NotificationScreen> = {}): NotificationScreen => ({
  settings,
  devices: [device],
  server: { webpush: true, email: false, workerSeenAt: '2026-12-11T00:00:00.000Z', workerStale: false },
  vapidPublicKey: 'BKey',
  ...extra,
});

describe('form', () => {
  it('round-trips settings through the form and turns an empty address into null', () => {
    const form = formFromSettings({ ...settings, channels: ['email', 'webpush'], emailTo: 'a@b.id' });
    expect(form).toEqual({
      digestTime: '07:30',
      quietStart: '22:00',
      quietEnd: '07:00',
      skipWeekends: false,
      webpush: true,
      email: true,
      emailTo: 'a@b.id',
    });
    expect(inputFromForm(form)).toEqual({
      digestTime: '07:30',
      quietStart: '22:00',
      quietEnd: '07:00',
      skipWeekends: false,
      channels: ['webpush', 'email'],
      emailTo: 'a@b.id',
    });
    expect(inputFromForm({ ...form, email: false, emailTo: '   ' })).toMatchObject({ channels: ['webpush'], emailTo: null });
  });

  it('counts a change only when the saved settings would differ', () => {
    const form = formFromSettings(settings);
    expect(formChanged(form, settings)).toBe(false);
    expect(formChanged({ ...form, emailTo: '  ' }, settings)).toBe(false);
    expect(formChanged({ ...form, digestTime: '08:00' }, settings)).toBe(true);
    expect(formChanged({ ...form, webpush: false }, settings)).toBe(true);
  });

  it('describes quiet hours, including none and across midnight', () => {
    expect(quietSummary({ quietStart: '22:00', quietEnd: '07:00' })).toBe('22.00 sampai 07.00 besoknya');
    expect(quietSummary({ quietStart: '07:00', quietEnd: '07:00' })).toBe('Tidak ada jam tenang');
    expect(quietSummary({ quietStart: '13:00', quietEnd: '15:00' })).toBe('13.00 sampai 15.00');
    expect(quietSummary({ quietStart: '', quietEnd: '15:00' })).toBe('');

    // Saying nothing is deferred when there are no quiet hours to defer to.
    expect(quietHint({ quietStart: '07:00', quietEnd: '07:00' })).toBe('Tidak ada jam tenang.');
    expect(quietHint({ quietStart: '22:00', quietEnd: '07:00' })).toBe(
      '22.00 sampai 07.00 besoknya. Digest dan pengingat ditunda sampai jam tenang selesai.',
    );
  });
});

describe('this device', () => {
  it('is active only when this browser subscription is on the list', () => {
    expect(webPushState(screen(), 'supported', 'abc')).toBe('active');
    expect(webPushState(screen(), 'supported', 'other')).toBe('inactive');
    expect(webPushState(screen(), 'supported', null)).toBe('inactive');
  });

  it('says why it cannot be turned on', () => {
    expect(webPushState(screen(), 'unsupported', null)).toBe('unsupported');
    expect(webPushState(screen(), 'denied', null)).toBe('denied');
    expect(webPushState(screen({ vapidPublicKey: null }), 'supported', null)).toBe('unconfigured');
    const cannot = screen({ server: { webpush: false, email: false, workerSeenAt: '2026-12-11T00:00:00.000Z', workerStale: false } });
    expect(webPushState(cannot, 'supported', null)).toBe('unconfigured');
  });

  it('does not call an unseen worker unconfigured', () => {
    const unseen = screen({ server: { webpush: false, email: false, workerSeenAt: null, workerStale: false } });
    expect(webPushState(unseen, 'supported', null)).toBe('inactive');
  });

  it('hashes an endpoint the way the server does', async () => {
    // echo -n "abc" | sha256sum
    expect(await endpointHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('test send', () => {
  it('is held back when nothing could ever be sent', () => {
    expect(testBlockedBy(screen())).toBeNull();
    expect(testBlockedBy(screen({ settings: { ...settings, channels: [] } }))).toBe('off');
    expect(testBlockedBy(screen({ server: { webpush: false, email: false, workerSeenAt: null, workerStale: false } }))).toBe('workerNeverSeen');
    expect(testBlockedBy(screen({ server: { webpush: false, email: true, workerSeenAt: '2026-12-11T00:00:00.000Z', workerStale: false } }))).toBe(
      'workerCannotSend',
    );
  });

  it('says what happened to each delivery', () => {
    expect(deliveryLine('pending', null)).toEqual({ text: 'Menunggu worker', tone: 'wait' });
    expect(deliveryLine('sending', null)).toEqual({ text: 'Menunggu worker', tone: 'wait' });
    expect(deliveryLine('sent', null)).toEqual({ text: 'Terkirim', tone: 'ok' });
    expect(deliveryLine('failed', 'timeout')).toEqual({ text: 'Gagal (timeout)', tone: 'bad' });
    expect(deliveryLine('gone', null)).toEqual({ text: 'Perangkat tidak lagi terdaftar', tone: 'bad' });
    expect(deliveryLine('unknown', null)).toEqual({ text: 'Hasil tidak diketahui', tone: 'bad' });
  });
});

describe('lastSentLabel', () => {
  const now = new Date('2026-12-11T03:00:00.000Z');

  it('names today and yesterday on the owner wall clock', () => {
    expect(lastSentLabel(null, now, 'Asia/Jakarta')).toBe('Belum pernah terkirim');
    expect(lastSentLabel('2026-12-11T00:30:00.000Z', now, 'Asia/Jakarta')).toBe('Terakhir terkirim hari ini, 07.30');
    expect(lastSentLabel('2026-12-10T00:30:00.000Z', now, 'Asia/Jakarta')).toBe('Terakhir terkirim kemarin, 07.30');
    expect(lastSentLabel('2026-12-01T00:30:00.000Z', now, 'Asia/Jakarta')).toBe('Terakhir terkirim 1 Des, 07.30');
  });
});
