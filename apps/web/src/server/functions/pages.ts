import { PAGE_KIND } from '@archlin/modules-knowledge/server';
import {
  changeNoteTypeInputSchema,
  createLinkedPageInputSchema,
  createPageInputSchema,
  duplicatePageInputSchema,
  overwritePageInputSchema,
  pageScreenInputSchema,
  renamePageInputSchema,
  savePageInputSchema,
  suggestPagesInputSchema,
} from '@archlin/modules-knowledge/shared';
import type { PageScreen, PageSuggestion, PageView, SaveResult } from '@archlin/modules-knowledge/shared';
import { getContainer } from '~/server/container';
import { authedFn, strictInput } from '~/server/fn';

export const createPageFn = authedFn
  .validator(strictInput(createPageInputSchema))
  .handler(({ data, context }): Promise<{ entityId: string; spaceSlug: string }> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.createPage(tx, data));
  });

export const pageFn = authedFn
  .validator(strictInput(pageScreenInputSchema))
  .handler(({ data, context }): Promise<PageScreen> => {
    const { uow, knowledge } = getContainer();
    // recordView writes, so the whole screen is read in one write transaction even when the view is not counted.
    return uow.write(context.auth.scope, (tx) => knowledge.pages.screen(tx, data));
  });

export const savePageFn = authedFn
  .validator(strictInput(savePageInputSchema))
  .handler(({ data, context }): Promise<SaveResult> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.savePage(tx, data));
  });

export const saveConflictCopyFn = authedFn
  .validator(strictInput(savePageInputSchema))
  .handler(({ data, context }): Promise<{ versionId: string }> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.saveConflictCopy(tx, data));
  });

export const overwritePageFn = authedFn
  .validator(strictInput(overwritePageInputSchema))
  .handler(({ data, context }): Promise<SaveResult> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.overwritePage(tx, data));
  });

export const renamePageFn = authedFn
  .validator(strictInput(renamePageInputSchema))
  .handler(({ data, context }): Promise<{ version: number }> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.renamePage(tx, data));
  });

export const suggestPagesFn = authedFn
  .validator(strictInput(suggestPagesInputSchema))
  .handler(({ data, context }): Promise<PageSuggestion[]> => {
    const { uow, search } = getContainer();
    return uow.read(context.auth.scope, async (tx) => {
      const suggestions = await search.suggestTitles(tx, {
        q: data.q,
        kinds: [PAGE_KIND],
        activeSpaceId: data.spaceId,
        excludeId: data.excludeId,
      });
      return suggestions.map((row) => ({
        entityId: row.entityId,
        title: row.title,
        icon: row.icon,
        spaceId: row.spaceId,
        spaceSlug: row.spaceSlug,
        spaceName: row.spaceName,
      }));
    });
  });

export const createLinkedPageFn = authedFn
  .validator(strictInput(createLinkedPageInputSchema))
  .handler(({ data, context }): Promise<{ entityId: string; spaceSlug: string }> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.createLinkedPage(tx, data));
  });

export const duplicatePageFn = authedFn
  .validator(strictInput(duplicatePageInputSchema))
  .handler(({ data, context }): Promise<{ entityId: string; spaceSlug: string; count: number }> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.duplicatePage(tx, data));
  });

export const changeNoteTypeFn = authedFn
  .validator(strictInput(changeNoteTypeInputSchema))
  .handler(({ data, context }): Promise<PageView> => {
    const { uow, knowledge } = getContainer();
    return uow.write(context.auth.scope, (tx) => knowledge.pages.changeNoteType(tx, data));
  });
