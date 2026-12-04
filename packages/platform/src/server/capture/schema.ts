import type { ColumnType } from 'kysely';
import type { CaptureSourceAdapter, InboxStatus } from '../../contracts';

export interface InboxItemsTable {
  id: string;
  owner_id: string;
  source_adapter: CaptureSourceAdapter;
  source_label: string | null;
  raw_text: string;
  url: string | null;
  // jsonb ParsedCapture, validated when read.
  parsed: unknown;
  status: InboxStatus;
  snoozed_until: Date | null;
  result_entity_id: string | null;
  client_capture_id: string;
  request_hash: string;
  created_at: Date;
  triaged_at: Date | null;
  discarded_at: Date | null;
}

export interface InboxItemFilesTable {
  id: string;
  owner_id: string;
  inbox_item_id: string;
  position: number;
  blob_sha256: string;
  filename: string;
  mime: string;
  // pg returns bigint columns as strings.
  size: ColumnType<string, number, never>;
}

export interface CaptureDatabase {
  inbox_items: InboxItemsTable;
  inbox_item_files: InboxItemFilesTable;
}
