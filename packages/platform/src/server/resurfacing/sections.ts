import type { BriefingSectionDefinition } from '@archlin/kernel';
import { SECTION_COPY } from './copy';

export const PLATFORM_SECTION_IDS = {
  reminders: 'platform.reminders',
  pinned: 'platform.pinned',
  review: 'platform.review',
  inbox: 'platform.inbox',
  rediscover: 'platform.rediscover',
} as const;

// Orders are spaced out so a module can place its section between two of these.
export const PLATFORM_SECTIONS: readonly BriefingSectionDefinition[] = [
  { id: PLATFORM_SECTION_IDS.reminders, icon: 'alarm', order: 10, ...SECTION_COPY.reminders },
  { id: PLATFORM_SECTION_IDS.pinned, icon: 'push-pin', order: 20, ...SECTION_COPY.pinned },
  { id: PLATFORM_SECTION_IDS.review, icon: 'brain', order: 30, ...SECTION_COPY.review },
  { id: PLATFORM_SECTION_IDS.inbox, icon: 'tray', order: 40, ...SECTION_COPY.inbox },
  { id: PLATFORM_SECTION_IDS.rediscover, icon: 'magnifying-glass', order: 50, ...SECTION_COPY.rediscover },
];
