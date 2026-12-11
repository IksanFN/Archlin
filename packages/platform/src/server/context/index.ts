export { containsKeyword, foldText } from './keyword-match';
export type { ContextDatabase, ContextTriggersTable } from './schema';
export { createExplicitTriggerSource, EXPLICIT_TRIGGER_SCORE } from './sources/explicit-trigger';
export { createTriggerService } from './trigger-service';
export type { TriggerService } from './trigger-service';
