import { messages } from '../i18n/id';

const SECONDS = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatSaveDuration(ms: number): string {
  return messages.capture.done.duration(SECONDS.format(ms / 1000));
}
