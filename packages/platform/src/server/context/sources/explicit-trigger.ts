import { sqlFor } from '@archlin/db/scoped';
import { defineContextSource } from '@archlin/kernel';
import type { ContextSource, RelatedItem, RelatedSeverity } from '@archlin/kernel';
import { sql } from 'kysely';
import { EXPLICIT_TRIGGER_SOURCE_ID } from '../../../contracts';
import type { TriggerType } from '../../../contracts';
import { ruleReason } from '../../resurfacing/copy';
import { containsKeyword, foldText } from '../keyword-match';
import type { ContextDatabase } from '../schema';

export const EXPLICIT_TRIGGER_SCORE = 3;

export function createExplicitTriggerSource(): ContextSource {
  return defineContextSource({
    id: EXPLICIT_TRIGGER_SOURCE_ID,

    async related(subject, tx) {
      const subjectId = subject.entity?.id ?? null;
      // A page never raises its own rules. Keyword rules all come back and are matched here, on folded text.
      const { rows } = await sql<{
        entity_id: string;
        trigger_type: TriggerType;
        trigger_value: string;
        severity: RelatedSeverity;
        message: string | null;
        target_name: string | null;
      }>`
        select t.entity_id, t.trigger_type, t.trigger_value, t.severity, t.message,
               case t.trigger_type
                 when 'tag' then (select g.name from public.tags g where g.id = t.trigger_value::uuid)
                 when 'space' then (select s.name from public.spaces s where s.id = t.trigger_value::uuid)
               end as target_name
        from public.context_triggers t
        join public.entities e on e.owner_id = t.owner_id and e.id = t.entity_id and e.deleted_at is null
        where t.entity_id is distinct from ${subjectId}::uuid
          and (t.trigger_type = 'keyword'
            or (t.trigger_type = 'entity' and t.trigger_value = ${subjectId}::text)
            or (t.trigger_type = 'tag' and t.trigger_value = any(${[...subject.tagIds]}::text[]))
            or (t.trigger_type = 'space' and t.trigger_value = ${subject.spaceId}::text))
        order by t.created_at, t.id`.execute(sqlFor<ContextDatabase>(tx));

      let folded: string | null = null;
      const mentioned = (keyword: string): boolean => {
        folded ??= foldText(`${subject.title}\n${subject.text}`);
        return containsKeyword(folded, foldText(keyword));
      };

      return rows.flatMap((row): RelatedItem[] => {
        if (row.trigger_type === 'keyword' && !mentioned(row.trigger_value)) return [];
        return [
          {
            entityId: row.entity_id,
            reason: ruleReason(row.trigger_type, row.target_name ?? row.trigger_value),
            score: EXPLICIT_TRIGGER_SCORE,
            severity: row.severity,
            ...(row.message === null ? {} : { message: row.message }),
          },
        ];
      });
    },
  });
}
