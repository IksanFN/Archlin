import { messages } from '../i18n/id';

export interface SpotlightCommand {
  id: 'open-trash' | 'open-system-status';
  label: string;
  to: '/settings/trash' | '/settings/system';
  keywords: readonly string[];
}

export const COMMANDS: readonly SpotlightCommand[] = [
  { id: 'open-trash', label: messages.search.openTrash, to: '/settings/trash', keywords: ['trash', 'sampah'] },
  {
    id: 'open-system-status',
    label: messages.search.openSystemStatus,
    to: '/settings/system',
    keywords: ['status', 'sistem', 'system', 'worker', 'backup'],
  },
];

export function matchCommands(query: string, commands: readonly SpotlightCommand[]): SpotlightCommand[] {
  const needles = query.trim().toLowerCase().split(/\s+/).filter((needle) => needle !== '');
  if (needles.length === 0) return [];
  return commands.filter((command) => {
    const words = [...command.keywords, ...command.label.toLowerCase().split(/\s+/)];
    return needles.every((needle) => words.some((word) => word.startsWith(needle)));
  });
}
