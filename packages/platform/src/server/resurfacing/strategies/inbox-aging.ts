import { sqlFor } from '@archlin/db/scoped';
import { defineResurfacingStrategy } from '@archlin/kernel';
import type { ResurfacingStrategy } from '@archlin/kernel';
import { sql } from 'kysely';
import { INBOX_AGING_DAYS } from '../../../contracts';
import { dueAt } from '../../capture/capture-service';
import { inboxReason } from '../copy';
import { PLATFORM_SECTION_IDS } from '../sections';

const ID = 'platform.inboxAging';

export function createInboxAgingStrategy(): ResurfacingStrategy {
  return defineResurfacingStrategy({
    id: ID,
    sections: [PLATFORM_SECTION_IDS.inbox],

    async collect(ctx, tx) {
      const agedBefore = new Date(ctx.now.getTime() - INBOX_AGING_DAYS * 86_400_000);
      const { rows } = await sql<{ open: number; aged: number }>`
        select count(*)::int as open, count(*) filter (where created_at < ${agedBefore})::int as aged
        from public.inbox_items
        where ${dueAt(ctx.now)}`.execute(sqlFor(tx));
      const { open = 0, aged = 0 } = rows[0] ?? {};
      if (open === 0) return [];
      return [
        {
          key: `inbox:${ctx.today}`,
          strategyId: ID,
          section: PLATFORM_SECTION_IDS.inbox,
          reason: inboxReason({ open, aged }),
          priority: aged,
          actions: [],
          notify: 'digest',
          count: open,
        },
      ];
    },
  });
}
