import { PLATFORM_NAMESPACE } from '@archlin/db/migrations';
import type { NamespacedMigrations } from '@archlin/db/migrations';
import { identityMigration } from './202611111200_identity';
import { outboxMigration } from './202611111210_outbox';
import { entitiesMigration } from './202611121000_entities';
import { linksMigration } from './202611161000_links';
import { blobsMigration } from './202611161010_blobs';
import { searchMigration } from './202611171200_search';
import { systemStatusMigration } from './202611171210_system_status';
import { captureMigration } from './202612041000_capture';
import { inboxResultIndexMigration } from './202612051000_inbox_result_index';
import { inboxTriagedClearedMigration } from './202612051010_inbox_triaged_cleared';
import { inboxUpdateColumnsMigration } from './202612051020_inbox_update_columns';
import { inboxTriagedKeepsLabelMigration } from './202612061000_inbox_triaged_keeps_label';
import { resurfacingMigration } from './202612111000_resurfacing';
import { contextTriggersMigration } from './202612111010_context_triggers';
import { notificationsMigration } from './202612111020_notifications';

// Local names follow `<12-digit timestamp>_<name>`.
export const platformMigrations: NamespacedMigrations = {
  namespace: PLATFORM_NAMESPACE,
  migrations: {
    '202611111200_identity': identityMigration,
    '202611111210_outbox': outboxMigration,
    '202611121000_entities': entitiesMigration,
    '202611161000_links': linksMigration,
    '202611161010_blobs': blobsMigration,
    '202611171200_search': searchMigration,
    '202611171210_system_status': systemStatusMigration,
    '202612041000_capture': captureMigration,
    '202612051000_inbox_result_index': inboxResultIndexMigration,
    '202612051010_inbox_triaged_cleared': inboxTriagedClearedMigration,
    '202612051020_inbox_update_columns': inboxUpdateColumnsMigration,
    '202612061000_inbox_triaged_keeps_label': inboxTriagedKeepsLabelMigration,
    '202612111000_resurfacing': resurfacingMigration,
    '202612111010_context_triggers': contextTriggersMigration,
    '202612111020_notifications': notificationsMigration,
  },
};
