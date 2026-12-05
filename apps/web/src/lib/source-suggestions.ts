import { SOURCE_LABEL_SUGGESTIONS } from '@archlin/platform/contracts';

// The device's last label leads: it is the one the owner most likely means again (spec 8.2 A5).
export function sourceSuggestions(deviceLast: string | null, recent: readonly string[]): string[] {
  return deviceLast === null ? [...recent] : [deviceLast, ...recent.filter((label) => label !== deviceLast)];
}

// A label already typed in full offers nothing, so it is left out.
export function matchingSources(labels: readonly string[], typed: string): string[] {
  const prefix = typed.toLocaleLowerCase('id-ID');
  return labels
    .filter((label) => label !== typed && label.toLocaleLowerCase('id-ID').startsWith(prefix))
    .slice(0, SOURCE_LABEL_SUGGESTIONS);
}
