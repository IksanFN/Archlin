import type { CaptureSourceAdapter } from '@archlin/platform/contracts';
import { PencilSimpleLineIcon, PlugsConnectedIcon, ShareNetworkIcon } from '@phosphor-icons/react/ssr';

const ICONS = { share: ShareNetworkIcon, quick: PencilSimpleLineIcon, api: PlugsConnectedIcon } as const;

export function SourceIcon({ adapter, size = 14, className }: { adapter: CaptureSourceAdapter; size?: number; className?: string }) {
  const Icon = ICONS[adapter];
  return <Icon aria-hidden="true" size={size} className={className} />;
}
