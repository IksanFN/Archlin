import { createHash } from 'node:crypto';
import { systemIds } from '@archlin/kernel';
import { createAuthHarness, SENTINEL, TEST_META, VALID_SETUP } from '@archlin/testing/auth';
import type { AuthHarness } from '@archlin/testing/auth';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_TOKEN_ACTIVE_MAX } from '../../contracts';
import { createApiTokenService } from './api-tokens';
import type { ApiTokenService } from './api-tokens';
import type { AuthContext, IssuedSession } from './sessions';

let h: AuthHarness;
let tokens: ApiTokenService;
let session: IssuedSession;
let ctx: AuthContext;

beforeAll(async () => {
  h = await createAuthHarness();
  tokens = createApiTokenService({ uow: h.uow, clock: h.clock, ids: systemIds, logger: h.deps.logger });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.reset();
  session = await h.auth.setup(VALID_SETUP, TEST_META);
  ctx = await h.auth.authenticate(session.token);
});

const reauthed = async (): Promise<AuthContext> => {
  await h.account.reauthenticate(ctx, { password: VALID_SETUP.password }, TEST_META);
  return h.auth.authenticate(session.token);
};

const count = async (sql: string): Promise<number> => (await h.asMigrator(sql)).rows[0].n;
const tokenCount = () => count('select count(*)::int as n from public.api_tokens');
const tokenEvents = async () =>
  (await h.asMigrator(`select event, metadata from public.security_events where event like 'api_token.%' order by id`)).rows;

describe('ApiTokenService', () => {
  it('create without a recent reauth answers reauth_required and writes nothing', async () => {
    await expect(tokens.create(ctx, { name: 'HP Android' }, TEST_META)).rejects.toMatchObject({ code: 'reauth_required' });
    expect(await tokenCount()).toBe(0);
  });

  it('create returns the token once, stores only its sha256, and the token authenticates with capture:write', async () => {
    const fresh = await reauthed();
    const { token, summary } = await tokens.create(fresh, { name: '  HP Android  ' }, TEST_META);

    expect(summary).toEqual({
      id: expect.any(String),
      name: 'HP Android',
      scopes: ['capture:write'],
      createdAt: h.clock.now().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    });
    const stored = (await h.asMigrator('select token_hash from public.api_tokens')).rows[0].token_hash;
    expect(stored).toBe(createHash('sha256').update(token).digest('hex'));
    expect(await h.auth.authenticateApiToken(token)).toMatchObject({ tokenId: summary.id, scopes: ['capture:write'] });
    expect(await tokenEvents()).toEqual([{ event: 'api_token.created', metadata: { tokenId: summary.id } }]);
  });

  it('list shows last use after a request and never the token or its hash', async () => {
    const fresh = await reauthed();
    const older = await tokens.create(fresh, { name: 'Lama' }, TEST_META);
    h.clock.advance(1_000);
    const newer = await tokens.create(fresh, { name: 'Baru' }, TEST_META);
    h.clock.advance(60_000);
    await h.auth.authenticateApiToken(older.token);

    const listed = await tokens.list(fresh);

    expect(listed.map((entry) => entry.name)).toEqual(['Baru', 'Lama']);
    expect(listed[1]?.lastUsedAt).toBe(h.clock.now().toISOString());
    const text = JSON.stringify(listed);
    for (const secret of [older.token, newer.token]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(createHash('sha256').update(secret).digest('hex'));
    }
  });

  it('revoke stops the token, records api_token.revoked with only the token id, and a second revoke is a no-op', async () => {
    const fresh = await reauthed();
    const { token, summary } = await tokens.create(fresh, { name: 'Skrip' }, TEST_META);

    await tokens.revoke(ctx, { tokenId: summary.id }, TEST_META);

    await expect(h.auth.authenticateApiToken(token)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect((await tokens.list(ctx))[0]?.revokedAt).toBe(h.clock.now().toISOString());
    expect((await tokenEvents()).at(-1)).toEqual({ event: 'api_token.revoked', metadata: { tokenId: summary.id } });

    h.clock.advance(60_000);
    await expect(tokens.revoke(ctx, { tokenId: summary.id }, TEST_META)).resolves.toBeUndefined();
    expect(await tokenEvents()).toHaveLength(2);
    await expect(tokens.revoke(ctx, { tokenId: systemIds.uuidv7() }, TEST_META)).rejects.toMatchObject({
      code: 'api_token_not_found',
    });
  });

  it('a twenty-first active token is refused with api_token_limit, and a revoked one frees a place', async () => {
    const fresh = await reauthed();
    const created = [];
    for (let i = 0; i < API_TOKEN_ACTIVE_MAX; i += 1) created.push(await tokens.create(fresh, { name: `t${i}` }, TEST_META));

    await expect(tokens.create(fresh, { name: 'lebih' }, TEST_META)).rejects.toMatchObject({ code: 'api_token_limit' });
    expect(await tokenCount()).toBe(API_TOKEN_ACTIVE_MAX);

    await tokens.revoke(fresh, { tokenId: created[0]?.summary.id ?? '' }, TEST_META);
    await expect(tokens.create(fresh, { name: 'pengganti' }, TEST_META)).resolves.toBeDefined();
  });

  it('parallel creates cannot pass the active token limit', async () => {
    const fresh = await reauthed();
    for (let i = 0; i < API_TOKEN_ACTIVE_MAX - 1; i += 1) await tokens.create(fresh, { name: `t${i}` }, TEST_META);
    // Opens the pool's connections first, so the creates below really overlap instead of queuing behind connection setup.
    await Promise.all([1, 2, 3].map(() => tokens.list(fresh)));

    const results = await Promise.allSettled([1, 2, 3].map((i) => tokens.create(fresh, { name: `p${i}` }, TEST_META)));

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await tokenCount()).toBe(API_TOKEN_ACTIVE_MAX);
  });

  it('never logs a token or its name', async () => {
    const fresh = await reauthed();
    h.logs.clear();
    const { token, summary } = await tokens.create(fresh, { name: `${SENTINEL} skrip` }, TEST_META);
    await tokens.revoke(fresh, { tokenId: summary.id }, TEST_META);

    expect(h.logs.text()).toContain(summary.id);
    expect(h.logs.text()).not.toContain(SENTINEL);
    expect(h.logs.text()).not.toContain(token);
  });
});
