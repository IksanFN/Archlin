import type { ParsedCapture, ParsedMessage } from '../../contracts';

export const SOURCE_PARSER_MAX_CHARS = 100_000;

// The two WhatsApp copy shapes of spec 8.2: "[date, time] name: text" and the exported "date, time - name: text".
const MESSAGE_PATTERNS: readonly RegExp[] = [
  /^\[(\d{1,2}[/.]\d{1,2}[/.]\d{2,4}),?\s(\d{1,2}[.:]\d{2})(?:[.:]\d{2})?\]\s([^:]+):\s(.*)$/u,
  /^(\d{1,2}[/.]\d{1,2}[/.]\d{2,4}),?\s(\d{1,2}[.:]\d{2})\s-\s([^:]+):\s(.*)$/u,
];
// Android puts left-to-right and right-to-left marks in front of copied lines.
const LEADING_BIDI_MARKS = /^[‎‏]+/u;

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

// Day first, as the Indonesian locale writes it. A date that does not exist in the calendar gives null, never a shifted one.
function localDateTime(date: string, time: string): string | null {
  const [day, month, rawYear] = date.split(/[/.]/);
  if (day === undefined || month === undefined || rawYear === undefined || rawYear.length === 3) return null;
  const year = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
  const [hour, minute] = time.split(/[.:]/).map(Number);
  if (hour === undefined || minute === undefined || hour > 23 || minute > 59) return null;
  const check = new Date(Date.UTC(year, Number(month) - 1, Number(day)));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== Number(month) - 1 || check.getUTCDate() !== Number(day)) {
    return null;
  }
  return `${pad(year, 4)}-${pad(Number(month))}-${pad(Number(day))}T${pad(hour)}:${pad(minute)}`;
}

function matchMessage(line: string): { sender: string; sentAt: string | null; first: string } | null {
  for (const pattern of MESSAGE_PATTERNS) {
    const found = pattern.exec(line);
    if (found === null) continue;
    const [, date = '', time = '', sender = '', first = ''] = found;
    return { sender: sender.trim(), sentAt: localDateTime(date, time), first };
  }
  return null;
}

function messageText(lines: string[]): string {
  let end = lines.length;
  while (end > 1 && lines[end - 1]?.trim() === '') end -= 1;
  return lines.slice(0, end).join('\n');
}

// Never throws: anything that does not start with a WhatsApp line is stored as plain text.
export function parseSource(text: string): ParsedCapture {
  // Bounded before any regex runs, counted in code points so a surrogate pair is never split (spec 13.4 K4).
  const bounded = text.length > SOURCE_PARSER_MAX_CHARS ? [...text].slice(0, SOURCE_PARSER_MAX_CHARS).join('') : text;
  const drafts: { sender: string; sentAt: string | null; lines: string[] }[] = [];
  for (const raw of bounded.split(/\r?\n/)) {
    const line = raw.replace(LEADING_BIDI_MARKS, '');
    const message = matchMessage(line);
    if (message !== null) {
      drafts.push({ sender: message.sender, sentAt: message.sentAt, lines: [message.first] });
      continue;
    }
    const current = drafts.at(-1);
    if (current !== undefined) current.lines.push(line);
    else if (line.trim() !== '') return { format: 'plain' };
  }
  if (drafts.length === 0) return { format: 'plain' };
  const messages: ParsedMessage[] = drafts.map(({ sender, sentAt, lines }) => ({ sender, sentAt, text: messageText(lines) }));
  return { format: 'whatsapp', messages };
}
