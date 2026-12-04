import { describe, expect, it } from 'vitest';
import { parseSource, SOURCE_PARSER_MAX_CHARS } from './source-parser';

describe('parseSource', () => {
  it('parses a WhatsApp copy with seconds and continuation lines', () => {
    expect(parseSource('[04/12/26 14.05.12] Rudi: Server prod down\nmohon cek\n[04/12/26 14.06.01] Sari: Sudah restart')).toEqual({
      format: 'whatsapp',
      messages: [
        { sender: 'Rudi', sentAt: '2026-12-04T14:05', text: 'Server prod down\nmohon cek' },
        { sender: 'Sari', sentAt: '2026-12-04T14:06', text: 'Sudah restart' },
      ],
    });
  });

  it('parses the exported chat format with a dash', () => {
    expect(parseSource('04/12/2026 14.05 - Rudi: deploy jam 9')).toEqual({
      format: 'whatsapp',
      messages: [{ sender: 'Rudi', sentAt: '2026-12-04T14:05', text: 'deploy jam 9' }],
    });
  });

  it('accepts dots, commas and colons', () => {
    expect(parseSource('[4.12.26, 14:05] Rudi: ok')).toMatchObject({ format: 'whatsapp', messages: [{ sentAt: '2026-12-04T14:05' }] });
  });

  it('keeps blank lines inside a message but not the ones that trail it', () => {
    expect(parseSource('\r\n[04/12/26 14.05] Rudi: satu\r\n\r\ndua\r\n\r\n[04/12/26 14.06] Sari: tiga\r\n')).toMatchObject({
      messages: [{ text: 'satu\n\ndua' }, { text: 'tiga' }],
    });
  });

  it('strips bidi marks before matching', () => {
    expect(parseSource('‎[04/12/26 14.05.12] Rudi: ok').format).toBe('whatsapp');
    expect(parseSource('‏‎04/12/26 14.05 - Rudi: ok').format).toBe('whatsapp');
  });

  it('keeps an impossible date or time as sentAt null', () => {
    expect(parseSource('[31/02/26 10.00] Rudi: x')).toMatchObject({ messages: [{ sentAt: null, text: 'x' }] });
    expect(parseSource('[01/02/26 25.00] Rudi: x')).toMatchObject({ messages: [{ sentAt: null }] });
    expect(parseSource('[01/02/26 10.60] Rudi: x')).toMatchObject({ messages: [{ sentAt: null }] });
    expect(parseSource('[01/02/226 10.00] Rudi: x')).toMatchObject({ messages: [{ sentAt: null }] });
    expect(parseSource('[29/02/28 10.00] Rudi: x')).toMatchObject({ messages: [{ sentAt: '2028-02-29T10:00' }] });
  });

  it('treats 12-hour copies, prose and a late timestamp line as plain', () => {
    expect(parseSource('[12/4/26, 2:05:12 PM] Rudi: hi')).toEqual({ format: 'plain' });
    expect(parseSource('12/4/26, 2:05 PM - Rudi: hi')).toEqual({ format: 'plain' });
    expect(parseSource('Halo semua')).toEqual({ format: 'plain' });
    expect(parseSource('catatan\n[04/12/26 14.05] Rudi: ok')).toEqual({ format: 'plain' });
    expect(parseSource('')).toEqual({ format: 'plain' });
    expect(parseSource('\n \n')).toEqual({ format: 'plain' });
  });

  it('reads at most the first 100,000 code points', () => {
    const prefix = '[04/12/26 14.05] Rudi: ';
    const parsed = parseSource(`${prefix}${'\u{1F600}'.repeat(SOURCE_PARSER_MAX_CHARS)}`);
    if (parsed.format !== 'whatsapp') throw new Error('expected a WhatsApp copy');
    expect([...(parsed.messages[0]?.text ?? '')].length).toBe(SOURCE_PARSER_MAX_CHARS - prefix.length);
    expect(parsed.messages[0]?.text.isWellFormed()).toBe(true);
  });

  it('never throws and stays fast on hostile input', () => {
    const started = performance.now();
    expect(parseSource('['.repeat(150_000)).format).toBe('plain');
    expect(parseSource(`[04/12/26 14.05] ${'a'.repeat(120_000)}`).format).toBe('plain');
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
