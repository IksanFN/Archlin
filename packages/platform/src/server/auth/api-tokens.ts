import { ownerOf, sqlFor } from '@archlin/db/scoped';
import { NotFoundError, ValidationError } from '@archlin/kernel';
import type { Clock, Ids, Logger, OwnerUnitOfWork } from '@archlin/kernel';
import { sql } from 'kysely';
import { API_TOKEN_ACTIVE_MAX, API_TOKEN_SCOPES, visibleText } from '../../contracts';
import type { ApiTokenIdInput, ApiTokenScope, ApiTokenSummary, CreateApiTokenInput, CreatedApiToken } from '../../contracts';
import { requireRecentReauth } from './reauth';
import { recordSecurityEvent } from './security-events';
import type { AuthContext, RequestMeta } from './sessions';
import { generateToken, hashToken } from './tokens';

export interface ApiTokenService {
  list(ctx: AuthContext): Promise<readonly ApiTokenSummary[]>;
  create(ctx: AuthContext, input: CreateApiTokenInput, meta: RequestMeta): Promise<CreatedApiToken>;
  revoke(ctx: AuthContext, input: ApiTokenIdInput, meta: RequestMeta): Promise<void>;
}

interface TokenRow {
  id: string;
  name: string;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

const isScope = (value: string): value is ApiTokenScope => (API_TOKEN_SCOPES as readonly string[]).includes(value);

function toSummary(row: TokenRow): ApiTokenSummary {
  const scopes = row.scopes.filter(isScope);
  if (scopes.length !== row.scopes.length) throw new Error('Unexpected API token scope');
  return {
    id: row.id,
    name: row.name,
    scopes,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
  };
}

export function createApiTokenService(deps: { uow: OwnerUnitOfWork; clock: Clock; ids: Ids; logger: Logger }): ApiTokenService {
  const { uow, clock, ids, logger } = deps;

  return {
    async list(ctx) {
      const { rows } = await uow.read(ctx.scope, (tx) =>
        sql<TokenRow>`
          select id, name, scopes, created_at, last_used_at, revoked_at from public.api_tokens
          order by created_at desc, id desc
        `.execute(sqlFor(tx)),
      );
      return rows.map(toSummary);
    },

    async create(ctx, input, meta) {
      const now = clock.now();
      requireRecentReauth(ctx, now);
      const token = generateToken();
      const id = ids.uuidv7();
      const name = visibleText(input.name);
      const scopes: ApiTokenScope[] = ['capture:write'];
      await uow.write(ctx.scope, async (tx) => {
        const trx = sqlFor(tx);
        // Parallel creates take turns on the account row, so the count below cannot be stale when the token is inserted.
        await sql`select 1 from public.users where id = ${ownerOf(tx)}::uuid for no key update`.execute(trx);
        const { rows } = await sql<{ active: number }>`
          select count(*)::int as active from public.api_tokens where revoked_at is null
        `.execute(trx);
        if ((rows[0]?.active ?? 0) >= API_TOKEN_ACTIVE_MAX) {
          throw new ValidationError('api_token_limit', 'Jumlah token aktif sudah maksimal');
        }
        await sql`
          insert into public.api_tokens (id, owner_id, name, token_hash, scopes, created_at)
          values (${id}::uuid, ${ownerOf(tx)}::uuid, ${name}, ${hashToken(token)}, ${scopes}::text[], ${now})
        `.execute(trx);
        await recordSecurityEvent(tx, {
          event: 'api_token.created',
          meta,
          now,
          sessionPublicId: ctx.sessionPublicId,
          metadata: { tokenId: id },
        });
      });
      logger.info({ outcome: 'api_token_created', tokenId: id });
      const summary = { id, name, scopes, createdAt: now.toISOString(), lastUsedAt: null, revokedAt: null };
      return { token, summary };
    },

    async revoke(ctx, input, meta) {
      const now = clock.now();
      const revoked = await uow.write(ctx.scope, async (tx) => {
        const trx = sqlFor(tx);
        const { rows } = await sql<{ id: string }>`
          update public.api_tokens set revoked_at = ${now}
          where id = ${input.tokenId}::uuid and revoked_at is null
          returning id
        `.execute(trx);
        const row = rows[0];
        if (row === undefined) {
          const found = await sql`select 1 from public.api_tokens where id = ${input.tokenId}::uuid`.execute(trx);
          if (found.rows.length === 0) throw new NotFoundError('api_token_not_found', 'Token tidak ditemukan');
          return null;
        }
        await recordSecurityEvent(tx, {
          event: 'api_token.revoked',
          meta,
          now,
          sessionPublicId: ctx.sessionPublicId,
          metadata: { tokenId: row.id },
        });
        return row.id;
      });
      if (revoked !== null) logger.info({ outcome: 'api_token_revoked', tokenId: revoked });
    },
  };
}
