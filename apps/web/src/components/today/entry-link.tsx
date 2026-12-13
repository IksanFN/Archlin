import type { BriefingEntityView } from '@archlin/platform/contracts';
import { Link } from '@tanstack/react-router';
import { messages } from '~/i18n/id';

// Opening the note is reading it, not reviewing it: only the buttons record anything.
export function EntryLink({ entity, className }: { entity: BriefingEntityView; className?: string }) {
  return (
    <Link to="/s/$spaceSlug/p/$entityId" params={{ spaceSlug: entity.spaceSlug, entityId: entity.id }} className={className}>
      {entity.title === '' ? messages.page.untitled : entity.title}
    </Link>
  );
}
