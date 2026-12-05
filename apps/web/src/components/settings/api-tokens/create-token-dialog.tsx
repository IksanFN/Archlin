import { API_TOKEN_NAME_MAX_CHARS, visibleText } from '@archlin/platform/contracts';
import { Button } from '@archlin/ui/components/button';
import { CopyButton } from '@archlin/ui/components/copy-button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@archlin/ui/components/dialog';
import { FormField } from '@archlin/ui/components/form-field';
import { InlineStatus } from '@archlin/ui/components/inline-status';
import { Input } from '@archlin/ui/components/input';
import { TagIcon } from '@phosphor-icons/react/ssr';
import { useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { messages } from '~/i18n/id';
import { messageForError } from '~/lib/client-errors';
import { useReturnFocus } from '~/lib/use-return-focus';
import { createApiTokenFn } from '~/server/functions/api-tokens';
import { useReauth } from '../reauth-dialog';

const copy = messages.settings.apiTokens;

export function CreateTokenDialog({ open, onClose, onCreated }: { open: boolean; onClose(): void; onCreated(): void }) {
  // The token lives only here: the server keeps its hash, so closing the dialog drops the last copy.
  const [token, setToken] = useState<string | null>(null);
  const focus = useReturnFocus();
  const close = () => {
    setToken(null);
    onClose();
  };
  const holdOpen = (event: Event) => {
    if (token !== null) event.preventDefault();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent {...focus} aria-describedby={undefined} onEscapeKeyDown={holdOpen} onInteractOutside={holdOpen}>
        {token === null ? (
          <NameForm
            onCreated={(created) => {
              setToken(created);
              onCreated();
            }}
          />
        ) : (
          <TokenPanel token={token} onDone={close} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function NameForm({ onCreated }: { onCreated(token: string): void }) {
  const reauth = useReauth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (pending) return;
    if (visibleText(name) === '') {
      setNameError(copy.nameRequired);
      setAttempt((current) => current + 1);
      inputRef.current?.focus();
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      await reauth(async () => {
        const created = await createApiTokenFn({ data: { name } });
        onCreated(created.token);
      });
    } catch (error) {
      const shown = messageForError(error);
      if (shown.kind === 'redirect_login') {
        await navigate({ to: '/login' });
        return;
      }
      setFailure(shown.kind === 'toast' ? shown.text : messages.errors.invalidField);
    } finally {
      setPending(false);
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>{copy.create}</DialogTitle>
      </DialogHeader>
      <FormField label={copy.nameLabel} helper={copy.nameHelper} error={nameError} invalidAttempt={attempt}>
        {(control) => (
          <Input
            {...control}
            ref={inputRef}
            autoFocus
            autoComplete="off"
            maxLength={API_TOKEN_NAME_MAX_CHARS}
            className="[@media(pointer:coarse)]:h-11"
            leadingIcon={<TagIcon aria-hidden="true" />}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(undefined);
            }}
          />
        )}
      </FormField>
      {failure === null ? null : <InlineStatus variant="danger">{failure}</InlineStatus>}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">{messages.common.cancel}</Button>
        </DialogClose>
        <Button type="submit" loading={pending}>
          {copy.create}
        </Button>
      </DialogFooter>
    </form>
  );
}

function TokenPanel({ token, onDone }: { token: string; onDone(): void }) {
  return (
    <div className="grid min-w-0 gap-4">
      <DialogHeader>
        <DialogTitle>{copy.shownTitle}</DialogTitle>
      </DialogHeader>
      <div className="flex min-w-0 flex-col items-start gap-2 rounded-md border border-line-subtle bg-overlay p-3">
        <code data-testid="created-token" className="w-full font-mono text-small break-all text-fg">
          {token}
        </code>
        <CopyButton value={token} labels={{ copy: copy.copyToken, copied: copy.copied, failed: copy.copyFailed }} variant="outline" size="row" className="[@media(pointer:coarse)]:h-11" />
      </div>
      <InlineStatus variant="attention">{copy.onceWarning}</InlineStatus>
      <DialogFooter>
        <Button onClick={onDone}>{copy.done}</Button>
      </DialogFooter>
    </div>
  );
}
