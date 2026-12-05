import type { ParsedCapture } from '@archlin/platform/contracts';

export function firstMessageMeta(parsed: ParsedCapture): { sender: string; sentAt: string | null } | null {
  const first = parsed.format === 'whatsapp' ? parsed.messages[0] : undefined;
  return first === undefined ? null : { sender: first.sender, sentAt: first.sentAt };
}

// One copied message reads better without the prefix its header already shows; several keep their senders.
export function messageBody(rawText: string, parsed: ParsedCapture): string {
  const only = parsed.format === 'whatsapp' && parsed.messages.length === 1 ? parsed.messages[0] : undefined;
  return only === undefined ? rawText : only.text;
}

// 'YYYY-MM-DDTHH:mm' as the phone wrote it, with no zone, so it is cut apart instead of read into a Date.
export function formatSentTime(sentAt: string): string {
  return sentAt.slice(11, 16).replace(':', '.');
}

export function formatSentDateTime(sentAt: string): string {
  const [year, month, day] = sentAt.slice(0, 10).split('-');
  return `${Number(day)}/${Number(month)}/${(year ?? '').slice(2)} ${formatSentTime(sentAt)}`;
}
