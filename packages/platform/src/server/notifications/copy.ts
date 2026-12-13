// The only place notification text is written: it leaves the server, so it carries counts, never titles or content.
import { firstCodePoints } from '../../contracts';
import type { DigestCounts } from '../../contracts';

export const NOTIFICATION_COPY = {
  digestTitle: 'Hari ini',
  reminderTitle: 'Pengingat',
  reminderBody: '1 catatan menunggu',
  // Kept on the record of a day with nothing to report; never sent.
  emptyDigestBody: 'Tidak ada yang perlu dilihat',
  testTitle: 'Tes notifikasi',
  testBody: 'Notifikasi dari Archlin berfungsi.',
  loginTitle: 'Login baru',
  emailLinkLabel: 'Buka',
} as const;

export const NOTIFICATION_TTL_SECONDS = { digest: 43_200, reminder: 21_600, test: 300, login: 3_600 } as const;

// The intent column holds this many characters.
const BODY_MAX_CHARS = 200;

export function digestBody(counts: DigestCounts): string {
  let body = '';
  // Whole sections only: a module label of any length must not cost the whole digest.
  for (const { count, label } of counts.sections) {
    const next = `${body}${body === '' ? '' : ' · '}${count} ${label}`;
    if ([...next].length > BODY_MAX_CHARS) return body === '' ? firstCodePoints(next, BODY_MAX_CHARS) : body;
    body = next;
  }
  return body;
}

export function loginBody(device: string, localTime: string): string {
  return `${device} · ${localTime.replace(':', '.')}`;
}
