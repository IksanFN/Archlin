import { API_TOKEN_ACTIVE_MAX } from '@archlin/platform/contracts';
import type { ApiTokenSummary } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@archlin/ui/components/dialog';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Skeleton } from '@archlin/ui/components/skeleton';
import { toast } from '@archlin/ui/components/sonner';
import { cn } from '@archlin/ui/lib/utils';
import { EmptyState } from '@archlin/ui/shell/empty-state';
import { KeyIcon } from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useId, useState, useSyncExternalStore } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { formatDate, formatVersionTime } from '~/lib/format-time';
import { useAsyncData } from '~/lib/use-async-data';
import { useReturnFocus } from '~/lib/use-return-focus';
import { apiTokensFn, revokeApiTokenFn } from '~/server/functions/api-tokens';
import { CreateTokenDialog } from './create-token-dialog';

const copy = messages.settings.apiTokens;
const loadTokens = () => apiTokensFn({ data: {} });

const subscribeNoop = () => () => undefined;

// The server does not know the address the owner reaches it by, so the example takes it from the browser.
function usePageOrigin(): string {
  return useSyncExternalStore(subscribeNoop, () => window.location.origin, () => copy.hostPlaceholder);
}

function curlExample(origin: string): string {
  return [
    `curl -X POST ${origin}/api/capture \\`,
    '  -H "Authorization: Bearer <token>" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '{"text":"${copy.exampleText}","sourceLabel":"${copy.exampleSource}"}'`,
  ].join('\n');
}

export function ApiTokensPage({ timeZone }: { timeZone: string }) {
  const { state, reload } = useAsyncData(loadTokens);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiTokenSummary | null>(null);
  const limitId = useId();
  const origin = usePageOrigin();

  const tokens = state.status === 'ready' ? state.data : [];
  const full = tokens.filter((token) => token.revokedAt === null).length >= API_TOKEN_ACTIVE_MAX;

  return (
    <div className="flex min-w-0 flex-col gap-8 px-4 py-6 md:p-12">
      <header className="flex max-w-[760px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-h3 text-fg md:text-h2">{copy.title}</h1>
          {tokens.length === 0 ? null : (
            <Button disabled={full} aria-describedby={full ? limitId : undefined} onClick={() => setCreating(true)}>
              {copy.create}
            </Button>
          )}
        </div>
        <p className="text-body text-fg-muted">{copy.description}</p>
        {full ? (
          <p id={limitId} className="text-small text-fg-secondary">
            {messages.errors.codes.api_token_limit}
          </p>
        ) : null}
      </header>

      <div className="max-w-[760px] min-w-0">
        {state.status === 'loading' ? (
          <div role="status" aria-label={messages.common.loading} className="grid gap-4">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : state.status === 'error' ? (
          <div className="flex flex-col items-start gap-3">
            <InlineStatus variant="danger">{copy.loadFailed}</InlineStatus>
            <Button variant="outline" onClick={reload}>
              {messages.common.retry}
            </Button>
          </div>
        ) : tokens.length === 0 ? (
          <EmptyState
            icon={KeyIcon}
            title={copy.emptyTitle}
            body={copy.emptyBody}
            actions={<Button onClick={() => setCreating(true)}>{copy.create}</Button>}
          />
        ) : (
          <ul aria-label={copy.title} className="flex flex-col border-t border-line-subtle">
            {tokens.map((token) => (
              <TokenRow key={token.id} token={token} timeZone={timeZone} onRevoke={() => setRevoking(token)} />
            ))}
          </ul>
        )}
      </div>

      <section aria-labelledby={`${limitId}-example`} className="flex max-w-[760px] min-w-0 flex-col gap-2">
        <h2 id={`${limitId}-example`} className="font-mono text-micro tracking-[0.04em] text-fg-muted uppercase">
          {copy.exampleLabel}
        </h2>
        {/* Wrapped rather than scrolled, so no keyboard stop is needed to read it and a phone never scrolls sideways. */}
        <pre className="rounded-lg border border-line-subtle bg-surface p-4 font-mono text-micro leading-relaxed whitespace-pre-wrap wrap-anywhere text-fg-secondary">
          <code>{curlExample(origin)}</code>
        </pre>
      </section>

      <CreateTokenDialog open={creating} onClose={() => setCreating(false)} onCreated={reload} />
      <RevokeDialog token={revoking} onClose={() => setRevoking(null)} onRevoked={reload} />
    </div>
  );
}

function TokenRow({ token, timeZone, onRevoke }: { token: ApiTokenSummary; timeZone: string; onRevoke(): void }) {
  const revoked = token.revokedAt !== null;
  const nameId = useId();
  const used =
    token.lastUsedAt === null ? copy.neverUsed : copy.lastUsed(formatVersionTime(new Date(token.lastUsedAt), new Date(), timeZone));
  return (
    <li className="flex min-w-0 items-center gap-3 border-b border-line-subtle py-4">
      <KeyIcon aria-hidden="true" size={18} className="shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <p id={nameId} className={cn('text-ui font-medium break-words', revoked ? 'text-fg-muted' : 'text-fg')}>
          {token.name}
        </p>
        <p className="flex flex-wrap gap-x-3 font-mono text-micro text-fg-muted">
          <span>{copy.created(formatDate(new Date(token.createdAt), timeZone))}</span>
          <span>{used}</span>
        </p>
      </div>
      {revoked ? (
        <span className="shrink-0 text-small text-fg-muted">{copy.revoked}</span>
      ) : (
        <Button variant="ghost" aria-describedby={nameId} className="shrink-0 text-danger [@media(pointer:coarse)]:h-11" onClick={onRevoke}>
          {copy.revoke}
        </Button>
      )}
    </li>
  );
}

function RevokeDialog({ token, onClose, onRevoked }: { token: ApiTokenSummary | null; onClose(): void; onRevoked(): void }) {
  const [pending, setPending] = useState(false);
  const focus = useReturnFocus();
  const navigate = useNavigate();

  async function revoke(target: ApiTokenSummary): Promise<void> {
    setPending(true);
    try {
      await revokeApiTokenFn({ data: { tokenId: target.id } });
      toast(copy.revokedToast);
      onClose();
      onRevoked();
    } catch (error) {
      const shown = messageForError(error);
      if (shown.kind === 'redirect_login') await navigate({ to: '/login' });
      else if (shown.kind === 'toast') toast.error(shown.text);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={token !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent {...focus}>
        <DialogHeader>
          <DialogTitle>{token === null ? '' : copy.revokeTitle(token.name)}</DialogTitle>
          <DialogDescription>{copy.revokeBody}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{messages.common.cancel}</Button>
          </DialogClose>
          <Button variant="danger" loading={pending} onClick={() => (token === null ? undefined : void revoke(token))}>
            {copy.revoke}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
