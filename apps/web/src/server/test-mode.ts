import { sqlFor } from '@archlin/db/scoped';
import { systemIds } from '@archlin/kernel';
import type { Clock, OwnerScope, OwnerUnitOfWork } from '@archlin/kernel';
import { issueOwnerScope } from '@archlin/kernel/trusted';
import { DELIVERY_CHANNELS } from '@archlin/platform/contracts';
import type { DeliveryChannelId } from '@archlin/platform/contracts';
import {
  createIdentityGateway,
  createSearchEmbeddingTask,
  dispatchOnce,
  EMBED_DEBOUNCE_MS,
  EmbeddingUnavailableError,
  runDigest,
  runTimedReminders,
  writeWorkerHeartbeat,
} from '@archlin/platform/server';
import type { DeliveryChannel, EmbeddingProvider } from '@archlin/platform/server';
import { sql } from 'kysely';
import { z } from 'zod';
import type { WebContainer } from './container';
import type { WebEnv } from './env';

export interface ControllableClock extends Clock {
  advance(ms: number): void;
  set(date: Date): void;
}

export interface EmbeddingSwitch {
  setAvailable(available: boolean): void;
}

export function createControllableClock(start: Date): ControllableClock {
  let current = start.getTime();
  return {
    // A fresh Date per call, so a caller cannot move the clock by mutating what it received.
    now: () => new Date(current),
    advance(ms) {
      current += ms;
    },
    set(date) {
      current = date.getTime();
    },
  };
}

export function createEmbeddingSwitch(inner: EmbeddingProvider): EmbeddingProvider & EmbeddingSwitch {
  let available = true;
  return {
    get modelKey() {
      return inner.modelKey;
    },
    get dimensions() {
      return inner.dimensions;
    },
    get maxInputTokens() {
      return inner.maxInputTokens;
    },
    setAvailable(next) {
      available = next;
    },
    status() {
      return available ? inner.status() : 'error';
    },
    warmUp() {
      return inner.warmUp();
    },
    countTokens(text) {
      if (!available) throw new EmbeddingUnavailableError();
      return inner.countTokens(text);
    },
    async embedPassages(texts) {
      if (!available) throw new EmbeddingUnavailableError();
      return inner.embedPassages(texts);
    },
    async embedQuery(text) {
      if (!available) throw new EmbeddingUnavailableError();
      return inner.embedQuery(text);
    },
  };
}

const MAX_EMBED_ROUNDS = 50;

const clockBodySchema = z
  .strictObject({
    advanceMs: z.number().int().min(0).max(31_536_000_000).optional(),
    setIso: z.iso.datetime().optional(),
  })
  .refine((body) => Object.values(body).filter((value) => value !== undefined).length === 1);

const embeddingBodySchema = z.strictObject({
  available: z.boolean(),
});

const emptyBodySchema = z.strictObject({});

const json = (body: unknown, status: number): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const methodNotAllowed = (allow = 'POST'): Response => new Response(null, { status: 405, headers: { allow } });

const invalidJson = (): Response =>
  json({ error: { code: 'invalid_input', message: 'Body bukan JSON yang valid', details: null } }, 422);

const invalidInput = (): Response =>
  json({ error: { code: 'invalid_input', message: 'Input tidak valid', details: null } }, 422);

async function parseBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  allowEmpty = false,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let body: unknown;
  if (allowEmpty) {
    const raw = await request.text();
    if (raw.trim() === '') {
      body = {};
    } else {
      try {
        body = JSON.parse(raw);
      } catch {
        return { ok: false, response: invalidJson() };
      }
    }
  } else {
    try {
      body = await request.json();
    } catch {
      return { ok: false, response: invalidJson() };
    }
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return { ok: false, response: invalidInput() };
  return { ok: true, data: parsed.data };
}

async function countPendingEmbeddings(uow: OwnerUnitOfWork, scope: OwnerScope, kinds: readonly string[]): Promise<number> {
  if (kinds.length === 0) return 0;
  return uow.read(scope, async (tx) => {
    const { rows } = await sql<{ count: number }>`
      select count(*)::int as count
      from public.search_documents d
      inner join public.entities e on e.owner_id = d.owner_id and e.id = d.entity_id
      where d.embedded_seq < d.embed_seq
        and d.embed_error is null
        and e.deleted_at is null
        and d.kind = any(${[...kinds]}::text[])`.execute(sqlFor(tx));
    return rows[0]?.count ?? 0;
  });
}

export interface RecordedMessage {
  channel: DeliveryChannelId;
  targetId: string;
  title: string;
  body: string;
  url: string;
  tag: string;
}

// Stands where a push service or a mail server would, so the E2E suite can read what would have left.
function createRecordingChannel(id: DeliveryChannelId): DeliveryChannel & { readonly sent: RecordedMessage[] } {
  const sent: RecordedMessage[] = [];
  return {
    id,
    sent,
    async deliver(target, { title, body, url, tag }) {
      sent.push({ channel: id, targetId: target.id, title, body, url, tag });
      return { status: 'sent' };
    },
  };
}

const recorders = DELIVERY_CHANNELS.map(createRecordingChannel);
const recordingChannels: ReadonlyMap<DeliveryChannelId, DeliveryChannel> = new Map(
  recorders.map((recorder) => [recorder.id, recorder]),
);

// The E2E server runs no worker: report both channels as one would, decide what is due, then send it.
async function runNotifications(container: TestModeContainer): Promise<{ queued: number; sent: number }> {
  const { db, uow, clock, logger, briefing, embedding } = container;
  const now = clock.now();
  await writeWorkerHeartbeat(db, {
    startedAt: now,
    now,
    embedding: embedding.status(),
    modelKey: embedding.modelKey,
    notifyChannels: DELIVERY_CHANNELS,
  });
  const deps = { uow, clock, ids: systemIds, logger };
  let queued = 0;
  let sent = 0;
  for (const ownerId of await createIdentityGateway(db).listOwnerIds()) {
    const scope = issueOwnerScope(ownerId);
    if ((await runDigest({ ...deps, briefing }, scope)) === 'queued') queued += 1;
    queued += await runTimedReminders(deps, scope);
    sent += (await dispatchOnce({ uow, clock, logger, channels: recordingChannels }, scope)).sent;
  }
  return { queued, sent };
}

// Serves /__test/* for the E2E suite. Everything here is inert unless ARCHLIN_TEST_MODE=1; the boot guard keeps that
// flag out of production (spec 13.4 K8).
export type TestModeContainer = Pick<
  WebContainer,
  'testClock' | 'embedding' | 'embeddingSwitch' | 'db' | 'uow' | 'registry' | 'searchIndexer' | 'clock' | 'logger' | 'briefing'
> & { env: Pick<WebEnv, 'testMode'> };

export async function handleTestRequest(request: Request, container: TestModeContainer): Promise<Response> {
  const { testClock } = container;
  if (!container.env.testMode || testClock === null) return new Response(null, { status: 404 });

  const { pathname } = new URL(request.url);
  if (pathname === '/__test/clock') {
    if (request.method !== 'POST') return methodNotAllowed();
    const parsed = await parseBody(request, clockBodySchema);
    if (!parsed.ok) return parsed.response;
    if (parsed.data.advanceMs !== undefined) testClock.advance(parsed.data.advanceMs);
    if (parsed.data.setIso !== undefined) testClock.set(new Date(parsed.data.setIso));
    return json({ now: testClock.now().toISOString() }, 200);
  }

  if (pathname === '/__test/embedding') {
    if (container.embeddingSwitch === null) return new Response(null, { status: 404 });
    if (request.method !== 'POST') return methodNotAllowed();
    const parsed = await parseBody(request, embeddingBodySchema);
    if (!parsed.ok) return parsed.response;
    container.embeddingSwitch.setAvailable(parsed.data.available);
    return json({ status: container.embedding.status() }, 200);
  }

  if (pathname === '/__test/search/embed') {
    if (request.method !== 'POST') return methodNotAllowed();
    const parsed = await parseBody(request, emptyBodySchema, true);
    if (!parsed.ok) return parsed.response;
    testClock.advance(EMBED_DEBOUNCE_MS);
    // A failed load is already logged by the container; the status check below reports it.
    await container.embedding.warmUp().catch(() => undefined);
    const ownerIds = await createIdentityGateway(container.db).listOwnerIds();
    const task = createSearchEmbeddingTask({
      uow: container.uow,
      registry: container.registry,
      indexer: container.searchIndexer,
      provider: container.embedding,
      clock: container.clock,
      logger: container.logger,
    });
    const signal = new AbortController().signal;
    const kinds = container.registry.searchableKinds;
    let totalPending = 0;
    for (const ownerId of ownerIds) {
      const scope = issueOwnerScope(ownerId);
      let pending = await countPendingEmbeddings(container.uow, scope, kinds);
      for (let round = 0; round < MAX_EMBED_ROUNDS && pending > 0 && container.embedding.status() === 'ready'; round += 1) {
        const before = pending;
        await task.run(scope, signal);
        pending = await countPendingEmbeddings(container.uow, scope, kinds);
        // A round that moves nothing means the rest is not due or leased on the frozen clock, so more rounds only spin.
        if (pending === before) break;
      }
      totalPending += pending;
    }
    return json({ pending: totalPending }, 200);
  }

  if (pathname === '/__test/notifications/run') {
    if (request.method !== 'POST') return methodNotAllowed();
    const parsed = await parseBody(request, emptyBodySchema, true);
    if (!parsed.ok) return parsed.response;
    return json(await runNotifications(container), 200);
  }

  if (pathname === '/__test/notifications/sent') {
    if (request.method === 'POST') for (const recorder of recorders) recorder.sent.length = 0;
    else if (request.method !== 'GET') return methodNotAllowed('GET, POST');
    return json(recorders.flatMap((recorder) => recorder.sent), 200);
  }

  return new Response(null, { status: 404 });
}
