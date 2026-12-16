import type { RelatedSeverity } from '@archlin/kernel';

export interface ContextTriggersTable {
  id: string;
  owner_id: string;
  entity_id: string;
  trigger_type: 'entity' | 'tag' | 'space' | 'keyword';
  // An entity, tag or space id in lowercase, or the keyword itself.
  trigger_value: string;
  severity: RelatedSeverity;
  message: string | null;
  created_at: Date;
}

export interface ContextDatabase {
  context_triggers: ContextTriggersTable;
}
