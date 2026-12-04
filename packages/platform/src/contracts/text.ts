// Limits count code points, as Postgres char_length does, so an emoji is one character and a pair is never split.
// A code point is at most two UTF-16 units, so only lengths between max and twice max need walking.

export function exceedsCodePoints(text: string, max: number): boolean {
  return text.length > max && (text.length > max * 2 || Array.from(text).length > max);
}

export function firstCodePoints(text: string, max: number): string {
  if (text.length <= max) return text;
  return Array.from(text.slice(0, max * 2))
    .slice(0, max)
    .join('');
}
