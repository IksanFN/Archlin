import { useSyncExternalStore } from 'react';

interface NavigatorWithUAData extends Navigator {
  userAgentData?: { platform?: string };
}

function platformName(): string {
  if (typeof navigator === 'undefined') return '';
  return (navigator as NavigatorWithUAData).userAgentData?.platform ?? navigator.platform;
}

export const isMacPlatform = (platform: string): boolean => /mac/i.test(platform);

const subscribeNoop = () => () => undefined;

// The server snapshot is empty, so SSR and hydration print the Windows labels and a Mac switches after mount.
export function useIsMac(): boolean {
  return useSyncExternalStore(subscribeNoop, () => isMacPlatform(platformName()), () => false);
}

export function currentPlatformIsMac(): boolean {
  return isMacPlatform(platformName());
}
