export { containsKeyword, foldText } from './keyword-match';
export type { ContextDatabase, ContextTriggersTable } from './schema';
export { ContextSettingsError, parseContextSettings } from './settings';
export type { ContextSettings } from './settings';
export { BACKLINK_SCORE, createBacklinkSource } from './sources/backlink';
export { createExplicitTriggerSource, EXPLICIT_TRIGGER_SCORE } from './sources/explicit-trigger';
export { createSimilarSource, SIMILAR_CHUNK_CANDIDATES, similarSql } from './sources/similar';
export { createTriggerService } from './trigger-service';
export type { TriggerService } from './trigger-service';
