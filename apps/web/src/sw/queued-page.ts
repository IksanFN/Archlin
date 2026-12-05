import { ARCHLIN_MARK, ARCHLIN_MARK_TIGHT_VIEW_BOX } from '@archlin/ui/lib/archlin-mark';
import { messages } from '../i18n/id';
import type { CaptureStore, QueuedCapture } from './capture-queue';

const APP_MARK = `<svg width="16" height="16" viewBox="${ARCHLIN_MARK_TIGHT_VIEW_BOX}" fill="currentColor" aria-hidden="true" class="h-4 w-4 text-fg">${ARCHLIN_MARK.paths.map((path) => `<path d="${path}"/>`).join('')}</svg>`;

export const QUEUED_PATH = '/capture/share/queued';
export const QUEUED_PAGE_CSP =
  "default-src 'self'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

// Mirrors SOURCE_LABEL_MAX_CHARS: importing the contracts would bundle Zod into the worker.
const SOURCE_LABEL_LIMIT = 120;

export type QueuedNotice = 'unreadable' | 'foreign' | 'unsaved';

export const readQueuedNotice = (value: string | null): QueuedNotice | null =>
  value === 'unreadable' || value === 'foreign' || value === 'unsaved' ? value : null;

export interface QueuedPageModel {
  focus: QueuedCapture | null;
  waiting: number;
  notice: QueuedNotice | null;
  stylesheet: string | null;
  theme: 'dark' | 'light';
}

export type QueuedAction =
  | { action: 'source'; cid: string; sourceLabel: string }
  | { action: 'retry'; cid: string }
  | { action: 'remove'; cid: string };

export function readQueuedAction(form: FormData): QueuedAction | null {
  const action = form.get('action');
  const cid = form.get('cid');
  if (typeof cid !== 'string' || cid === '') return null;
  if (action === 'retry' || action === 'remove') return { action, cid };
  if (action !== 'source') return null;
  const label = form.get('sourceLabel');
  return { action, cid, sourceLabel: typeof label === 'string' ? label : '' };
}

// The worker intercepts any form post to this path, so another site must not be able to relabel or remove a record.
export function isSameOriginReferrer(referrer: string, origin: string): boolean {
  return URL.canParse(referrer) && new URL(referrer).origin === origin;
}

const recordPath = (cid: string) => `${QUEUED_PATH}?cid=${encodeURIComponent(cid)}`;

export async function performQueuedAction(
  action: QueuedAction,
  store: CaptureStore,
  flush: () => Promise<ReadonlyMap<string, string>>,
): Promise<string> {
  if (action.action === 'retry') {
    const inboxItemId = (await flush()).get(action.cid);
    return inboxItemId === undefined ? recordPath(action.cid) : `/capture/share/done?id=${encodeURIComponent(inboxItemId)}`;
  }
  const record = await store.get(action.cid);
  if (record === undefined) return recordPath(action.cid);
  if (action.action === 'remove') {
    if (record.state === 'rejected') await store.delete(action.cid);
    return recordPath(action.cid);
  }
  const trimmed = [...action.sourceLabel.trim()].slice(0, SOURCE_LABEL_LIMIT).join('');
  const sourceLabel = trimmed === '' ? null : trimmed;
  await store.put({ ...record, sourceLabel, sourceEdited: record.sourceEdited === true || sourceLabel !== record.sourceLabel });
  await store.setMeta('lastSourceLabel', sourceLabel);
  return recordPath(action.cid);
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);

// Phosphor 2.1 regular paths, copied because the worker bundle must not pull in React.
const CLOUD_SLASH_PATH =
  'M53.92,34.62A8,8,0,1,0,42.08,45.38L81.32,88.55l-.06.12A65,65,0,0,0,72,88a64,64,0,0,0,0,128h88a87.34,87.34,0,0,0,31.8-5.93l10.28,11.31a8,8,0,1,0,11.84-10.76ZM160,200H72a48,48,0,0,1,0-96c1.1,0,2.2,0,3.3.12A88.4,88.4,0,0,0,72,128a8,8,0,0,0,16,0,72.25,72.25,0,0,1,5.06-26.54l87,95.7A71.66,71.66,0,0,1,160,200Zm88-72a87.89,87.89,0,0,1-22.35,58.61A8,8,0,0,1,213.71,176,72,72,0,0,0,117.37,70a8,8,0,0,1-9.48-12.89A88,88,0,0,1,248,128Z';
const WARNING_PATH =
  'M236.8,188.09,149.35,36.22h0a24.76,24.76,0,0,0-42.7,0L19.2,188.09a23.51,23.51,0,0,0,0,23.72A24.35,24.35,0,0,0,40.55,224h174.9a24.35,24.35,0,0,0,21.33-12.19A23.51,23.51,0,0,0,236.8,188.09ZM222.93,203.8a8.5,8.5,0,0,1-7.48,4.2H40.55a8.5,8.5,0,0,1-7.48-4.2,7.59,7.59,0,0,1,0-7.72L120.52,44.21a8.75,8.75,0,0,1,15,0l87.45,151.87A7.59,7.59,0,0,1,222.93,203.8ZM120,144V104a8,8,0,0,1,16,0v40a8,8,0,0,1-16,0Zm20,36a12,12,0,1,1-12-12A12,12,0,0,1,140,180Z';
const CHECK_PATH =
  'M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z';

const BUTTON = 'flex h-[52px] w-full cursor-pointer items-center justify-center rounded-pill px-[18px] text-ui font-medium';
const PRIMARY = `${BUTTON} bg-inverse text-inverse-fg hover:bg-inverse-hover active:bg-inverse-pressed`;
const SECONDARY = `${BUTTON} bg-surface-raised text-fg hover:bg-surface-hover active:bg-surface-pressed`;
const OUTLINE = `${BUTTON} border border-line-strong text-fg hover:bg-overlay active:bg-surface-hover`;
const FIELD = 'w-full rounded-[10px] border border-line-subtle bg-overlay px-3.5 text-[15px] text-fg';

const copy = messages.capture.queued;

function badge(path: string, tone: string): string {
  return `<span class="flex size-12 items-center justify-center rounded-pill bg-surface ${tone}"><svg width="22" height="22" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg></span>`;
}

function heading(icon: string, title: string, body: string): string {
  return `<div class="flex flex-col gap-3">${icon}<h1 class="text-[28px] leading-tight font-medium tracking-[-0.4px] break-words text-fg">${escapeHtml(title)}</h1><p class="text-[15px] leading-normal text-fg-muted">${escapeHtml(body)}</p></div>`;
}

function hidden(action: QueuedAction['action'], cid: string): string {
  return `<input type="hidden" name="action" value="${action}"><input type="hidden" name="cid" value="${escapeHtml(cid)}">`;
}

function actionForm(action: 'retry' | 'remove', cid: string, label: string, style: string): string {
  return `<form method="post" action="${QUEUED_PATH}">${hidden(action, cid)}<button type="submit" class="${style}">${escapeHtml(label)}</button></form>`;
}

const linkButton = (href: string, label: string) => `<a href="${href}" class="${PRIMARY}">${escapeHtml(label)}</a>`;
const inboxLink = `<a href="/inbox" class="flex h-11 items-center justify-center text-[15px] text-fg underline">${escapeHtml(copy.openInbox)}</a>`;

function sharedText(record: QueuedCapture): string {
  const parts = [record.text];
  if (record.title !== '' && !record.text.includes(record.title)) parts.unshift(record.title);
  if (record.url !== '' && !record.text.includes(record.url)) parts.push(record.url);
  return parts.filter((part) => part !== '').join('\n');
}

function sharedCard(record: QueuedCapture): string {
  const time = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit' }).format(record.createdAt);
  const text = sharedText(record);
  // A rejected record is kept so its text can be copied, which a clamped preview would prevent without script.
  const body =
    text === ''
      ? ''
      : record.state === 'rejected'
        ? `<textarea readonly rows="8" aria-label="${escapeHtml(copy.rejectedText)}" class="capture-text ${FIELD} py-3">${escapeHtml(text)}</textarea>`
        : `<p class="capture-text line-clamp-12 text-[15px] leading-normal whitespace-pre-wrap text-fg-secondary">${escapeHtml(text)}</p>`;
  const files =
    record.files.length === 0
      ? ''
      : `<ul aria-label="${escapeHtml(copy.files)}" class="flex flex-col gap-1.5">${record.files.map((file) => `<li class="rounded-[10px] border border-line-subtle bg-overlay px-3 py-2.5 text-small break-all text-fg">${escapeHtml(file.name)}</li>`).join('')}</ul>`;
  return `<div class="flex flex-col gap-2.5 rounded-2xl bg-surface p-4"><p class="font-mono text-micro tracking-[0.4px] text-fg-muted uppercase">${escapeHtml(copy.sharedAt(time))}</p>${body}${files}</div>`;
}

function sourceForm(record: QueuedCapture): string {
  return `<form id="source" method="post" action="${QUEUED_PATH}" class="flex flex-col gap-2">${hidden('source', record.clientCaptureId)}<label for="sourceLabel" class="text-small font-medium text-fg">${escapeHtml(copy.source)}</label><input id="sourceLabel" name="sourceLabel" maxlength="${SOURCE_LABEL_LIMIT}" value="${escapeHtml(record.sourceLabel ?? '')}" class="${FIELD} h-12"></form>`;
}

const saveSource = `<button type="submit" form="source" class="${SECONDARY}">${escapeHtml(copy.save)}</button>`;

interface View {
  title: string;
  content: string;
  actions: string;
}

function recordView(record: QueuedCapture): View {
  const cid = record.clientCaptureId;
  const waitingIcon = badge(CLOUD_SLASH_PATH, 'text-attention');
  if (record.state === 'rejected') {
    const reason = messages.errors.codes[record.rejection ?? ''] ?? copy.rejectedUnknown;
    return {
      title: copy.rejectedTitle,
      content: heading(badge(WARNING_PATH, 'text-danger'), copy.rejectedTitle, `${reason} ${copy.rejectedHint}`) + sharedCard(record),
      actions: actionForm('remove', cid, copy.remove, OUTLINE) + inboxLink,
    };
  }
  const retry = (style: string) => actionForm('retry', cid, copy.retry, style);
  const needsSignIn = record.state === 'auth_required';
  const state = needsSignIn
    ? `${copy.authState}. ${copy.authBody}`
    : record.state === 'sending'
      ? `${copy.sendingState}.`
      : `${copy.waitingState}. ${copy.waitingBody}`;
  return {
    title: copy.title,
    content: heading(waitingIcon, copy.title, state) + sharedCard(record) + sourceForm(record),
    actions: (needsSignIn ? linkButton('/login', copy.signIn) + saveSource + retry(SECONDARY) : retry(PRIMARY) + saveSource) + inboxLink,
  };
}

function pageView(model: QueuedPageModel): View {
  if (model.focus !== null) return recordView(model.focus);
  const [title, body] =
    model.notice === 'unreadable'
      ? [copy.unreadableTitle, copy.unreadableBody]
      : model.notice === 'foreign'
        ? [copy.foreignTitle, copy.foreignBody]
        : model.notice === 'unsaved'
          ? [copy.unsavedTitle, copy.unsavedBody]
          : [copy.goneTitle, copy.goneBody];
  const icon = model.notice === null ? badge(CHECK_PATH, 'text-fg-muted') : badge(WARNING_PATH, 'text-danger');
  return { title, content: heading(icon, title, body), actions: linkButton('/inbox', copy.openInbox) };
}

export function renderQueuedPage(model: QueuedPageModel): string {
  const view = pageView(model);
  const stylesheet = model.stylesheet === null ? '' : `<link rel="stylesheet" href="${escapeHtml(model.stylesheet)}">`;
  const pending =
    model.focus !== null && model.focus.state !== 'rejected' && model.waiting > 0
      ? `<p class="rounded-[10px] border border-line-subtle px-3.5 py-3 text-small text-fg-secondary">${escapeHtml(copy.pending(model.waiting))}</p>`
      : '';
  return `<!doctype html><html lang="id" data-theme="${model.theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(view.title)} · ${escapeHtml(messages.appName)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">${stylesheet}</head><body class="min-h-dvh font-sans text-body antialiased"><main class="mx-auto flex min-h-dvh w-full max-w-[560px] flex-col gap-5 px-6 py-5"><p class="flex items-center justify-center gap-2 font-mono text-micro tracking-[0.4px] text-fg-muted uppercase">${APP_MARK}${escapeHtml(copy.appLine)}</p>${view.content}${pending}<div class="mt-auto flex flex-col gap-2.5 pt-3">${view.actions}</div></main></body></html>`;
}
