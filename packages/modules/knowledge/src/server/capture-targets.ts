import { defineCaptureTarget } from '@archlin/kernel';
import type { CaptureItem, CaptureTarget, WriteTx } from '@archlin/kernel';
import type { CaptureModuleDeps } from '@archlin/platform/server';
import { captureAppendInputSchema, captureNewPageInputSchema, KB_APPEND_TARGET, KB_NEW_PAGE_TARGET } from '../shared/inputs';
import { createKnowledgeApi } from './api';
import { attachmentBlocks, captureCallout, captureQuote } from './capture-document';

export function createKnowledgeCaptureTargets(deps: CaptureModuleDeps): CaptureTarget[] {
  const { pages, attachments } = createKnowledgeApi(deps);

  // The blobs already hold the bytes, so each file only gains a reference from the page.
  async function attachFiles(tx: WriteTx, pageId: string, item: CaptureItem): Promise<string[]> {
    const attached: string[] = [];
    for (const file of item.files) {
      attached.push(
        await attachments.attachBlob(tx, {
          pageId,
          sha256: file.blobSha256,
          size: file.size,
          filename: file.filename,
          mime: file.mime,
        }),
      );
    }
    return attached;
  }

  return [
    defineCaptureTarget({
      id: KB_NEW_PAGE_TARGET,
      label: 'Jadikan catatan baru',
      icon: 'file-plus',
      inputSchema: captureNewPageInputSchema,
      async commit(item, input, tx) {
        const { entityId } = await pages.createPage(tx, { ...input, placement: 'last' });
        const attached = await attachFiles(tx, entityId, item);
        const quote = captureQuote(item);
        await pages.prependCapture(tx, {
          entityId,
          blocks: [...(quote === null ? [] : [quote]), ...attachmentBlocks(attached)],
          source: item.sourceLabel,
        });
        return { entityId };
      },
    }),
    defineCaptureTarget({
      id: KB_APPEND_TARGET,
      label: 'Tambahkan ke catatan',
      icon: 'note-pencil',
      inputSchema: captureAppendInputSchema,
      async commit(item, input, tx) {
        // Page row before the tree lock that attaching takes: orphan cleanup holds them in this order.
        await pages.lockLivePage(tx, input.entityId);
        const attachmentIds = await attachFiles(tx, input.entityId, item);
        await pages.appendCapture(tx, {
          entityId: input.entityId,
          block: captureCallout({ ...item, capturedAt: item.createdAt, attachmentIds }),
        });
        return { entityId: input.entityId };
      },
    }),
  ];
}
