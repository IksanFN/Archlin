const MARKS = /\p{M}/gu;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]/u;
const ENDS_IN_LETTER_OR_DIGIT = /[\p{L}\p{N}]$/u;

export function foldText(text: string): string {
  return text.normalize('NFKD').replace(MARKS, '').toLocaleLowerCase('id-ID');
}

// Plain string search, so a keyword is never read as a pattern. An occurrence inside a longer word does not count.
export function containsKeyword(foldedText: string, foldedKeyword: string): boolean {
  if (foldedKeyword === '') return false;
  for (let at = foldedText.indexOf(foldedKeyword); at !== -1; at = foldedText.indexOf(foldedKeyword, at + 1)) {
    const end = at + foldedKeyword.length;
    // Two UTF-16 units hold any one code point, whichever side of the match it sits on.
    const before = foldedText.slice(Math.max(0, at - 2), at);
    const after = foldedText.slice(end, end + 2);
    if (!ENDS_IN_LETTER_OR_DIGIT.test(before) && !LETTER_OR_DIGIT.test(after)) return true;
  }
  return false;
}
