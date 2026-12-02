import { messages } from '../i18n/id';

export interface SpotlightCommand {
  id: 'open-trash';
  label: string;
  to: '/settings/trash';
  keywords: readonly string[];
}

export const COMMANDS: readonly SpotlightCommand[] = [
  { id: 'open-trash', label: messages.search.openTrash, to: '/settings/trash', keywords: ['trash', 'sampah'] },
];

export function matchCommands(query: string, commands: readonly SpotlightCommand[]): SpotlightCommand[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  return commands.filter((command) =>
    [...command.keywords, ...command.label.toLowerCase().split(/\s+/)].some((word) => word.startsWith(needle)),
  );
}
