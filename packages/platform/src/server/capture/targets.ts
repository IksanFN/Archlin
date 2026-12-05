import type { Clock, EventPublisher, Ids } from '@archlin/kernel';
import type { TagService, TreeService } from '../entities';
import type { BlobService } from '../files';
import type { LinkService } from '../links';
import type { SearchIndexer } from '../search';

// What the composition root hands a module so it can build its capture targets.
export interface CaptureModuleDeps {
  tree: TreeService;
  tags: TagService;
  links: LinkService;
  blobs: BlobService;
  search: SearchIndexer;
  publisher: EventPublisher;
  clock: Clock;
  ids: Ids;
}
