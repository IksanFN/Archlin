import { createTransport } from 'nodemailer';
import type { DeliveryChannel, DeliveryErrorCode, DeliveryMessage, DeliveryResult, DeliveryTarget } from './channel';
import { NOTIFICATION_COPY } from './copy';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string;
  publicOrigin: string;
  proxy: string | null;
}

export interface MailTransport {
  sendMail(mail: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}

export function smtpTransportOptions(config: SmtpConfig) {
  const { host, port, secure, user, pass, proxy } = config;
  return {
    host,
    port,
    secure,
    // STARTTLS is otherwise only taken when offered, and a stripped offer would send the password in the clear.
    requireTLS: !secure && user !== null,
    ...(user === null || pass === null ? {} : { auth: { user, pass } }),
    ...(proxy === null ? {} : { proxy }),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  };
}

// Failures that happen before the message can have left.
const NOT_SENT = new Set(['EDNS', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ETLS', 'EPROXY']);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function errorCodeOf(error: unknown): DeliveryErrorCode {
  if (!(error instanceof Error)) return 'network';
  const { code, originalCode, responseCode } = error as Error & {
    code?: unknown;
    originalCode?: unknown;
    responseCode?: unknown;
  };
  if (code === 'EAUTH') return 'auth_failed';
  if (code === 'ETIMEDOUT') return 'timeout';
  if (code === 'EENVELOPE') return 'rejected';
  if (typeof responseCode === 'number' && responseCode >= 400) return responseCode >= 500 ? 'rejected' : 'server_error';
  if (NOT_SENT.has(text(code)) || NOT_SENT.has(text(originalCode))) return 'network';
  // Nodemailer reports a drop after the message body exactly like one before it.
  return code === 'ECONNECTION' || code === 'ESOCKET' ? 'connection_lost' : 'network';
}

export function createEmailChannel(
  config: SmtpConfig,
  transport: MailTransport = createTransport(smtpTransportOptions(config)),
): DeliveryChannel {
  async function deliver(target: DeliveryTarget, message: DeliveryMessage): Promise<DeliveryResult> {
    if (target.channel !== 'email') return { status: 'failed', error: 'channel_unavailable' };
    // A line break in an address is how extra headers get smuggled into a mail.
    if (/[\r\n]/.test(target.to)) return { status: 'failed', error: 'rejected' };
    try {
      await transport.sendMail({
        from: config.from,
        to: target.to,
        subject: message.title,
        text: `${message.body}\n\n${NOTIFICATION_COPY.emailLinkLabel}: ${config.publicOrigin}${message.url}`,
      });
      return { status: 'sent' };
    } catch (error) {
      return { status: 'failed', error: errorCodeOf(error) };
    }
  }

  return { id: 'email', deliver };
}
