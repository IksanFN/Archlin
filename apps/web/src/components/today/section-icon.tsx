import {
  AlarmIcon,
  BrainIcon,
  CubeIcon,
  FileIcon,
  MagnifyingGlassIcon,
  PushPinIcon,
  TrayIcon,
} from '@phosphor-icons/react/ssr';
import type { Icon } from '@phosphor-icons/react';

// The names a BriefingSectionDefinition carries; a module names one of these or gets the plain file.
const ICONS: Readonly<Record<string, Icon>> = {
  alarm: AlarmIcon,
  'push-pin': PushPinIcon,
  brain: BrainIcon,
  tray: TrayIcon,
  'magnifying-glass': MagnifyingGlassIcon,
  cube: CubeIcon,
};

export function SectionIcon({ icon, size = 16 }: { icon: string; size?: number }) {
  const Glyph = ICONS[icon] ?? FileIcon;
  return <Glyph aria-hidden="true" size={size} className="shrink-0" />;
}
