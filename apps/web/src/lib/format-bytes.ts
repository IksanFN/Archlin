const UNITS = ['B', 'KB', 'MB', 'GB'] as const;
const NUMBER_FORMAT = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });

export function formatBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let value = safe;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  // Step up when 1-decimal rounding pushes a sub-boundary value (e.g. 1_048_575 B) to 1024.
  if (Math.round(value * 10) / 10 >= 1024 && unitIndex < UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${NUMBER_FORMAT.format(value)} ${UNITS[unitIndex]}`;
}
