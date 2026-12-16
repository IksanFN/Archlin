export type {
  DeliveryChannel,
  DeliveryErrorCode,
  DeliveryMessage,
  DeliveryResult,
  DeliveryTarget,
} from './channel';
export { digestBody, loginBody, NOTIFICATION_COPY, NOTIFICATION_TTL_SECONDS } from './copy';
export { createEmailChannel, smtpTransportOptions } from './email-channel';
export type { MailTransport, SmtpConfig } from './email-channel';
export { createIntent, deliveryStatus } from './intents';
export type { IntentKind, IntentOutcome, NewIntent } from './intents';
export type { NotificationsDatabase } from './schema';
export { createNotificationSettingsService } from './settings-service';
export type { NotificationSettingsService } from './settings-service';
export { createPushSubscriptionService } from './subscriptions';
export type { PushSubscriptionService } from './subscriptions';
export { createWebPushChannel, webPushTopic } from './web-push-channel';
export type { WebPushConfig, WebPushSend } from './web-push-channel';
export {
  claimDeliveries,
  createDispatchTask,
  DELIVERY_BACKOFF_MS,
  DELIVERY_LEASE_MS,
  DELIVERY_MAX_ATTEMPTS,
  DISPATCH_BATCH,
  DISPATCH_INTERVAL_MS,
  dispatchOnce,
  recordResult,
  RESEND_AFTER_UNKNOWN,
} from './dispatcher';
export type { ClaimedDelivery, ClaimResult, DispatchDeps, DispatchOutcome } from './dispatcher';
export {
  BRIEFING_ACTION_RETENTION_DAYS,
  createNotificationMaintenanceTask,
  NOTIFICATION_MAINTENANCE_INTERVAL_MS,
  NOTIFICATION_RETENTION_DAYS,
} from './maintenance-task';
export { createDigestTask, DIGEST_INTERVAL_MS, DIGEST_REPEAT_GUARD_MS, runDigest } from './digest-task';
export type { DigestDeps, DigestRun } from './digest-task';
export { queueLoginAlert } from './login-alert';
export { createTimedReminderTask, runTimedReminders, TIMED_REMINDER_INTERVAL_MS } from './timed-reminder-task';
