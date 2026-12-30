import {
  setVapidDetails,
  sendNotification,
  type PushSubscription,
  type WebPushError,
} from 'web-push';

/**
 * Web Push (VAPID) delivery wrapper. Credentials come entirely from the
 * environment so the subsystem is a no-op until the operator provisions keys:
 *
 *   VAPID_PUBLIC_KEY   — base64url public key (also exposed to the client as
 *                        NEXT_PUBLIC_VAPID_PUBLIC_KEY)
 *   VAPID_PRIVATE_KEY  — base64url private key (server only)
 *   VAPID_SUBJECT      — a `mailto:` or https URL identifying the sender
 *
 * Generate a pair with:  npx web-push generate-vapid-keys
 */

export interface StoredPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushSendResult {
  ok: boolean;
  statusCode?: number;
  /** The subscription is permanently gone (404/410) and should be pruned. */
  gone: boolean;
  error?: string;
}

let configured: boolean | null = null;

function vapidSubject(): string {
  const subject = process.env.VAPID_SUBJECT?.trim();
  if (subject && (subject.startsWith('mailto:') || subject.startsWith('https://'))) {
    return subject;
  }
  // web-push requires a valid subject; fall back to a generic mailto.
  return 'mailto:notifications@nextkinhr.com';
}

/** True when VAPID keys are present, i.e. push can actually be sent. */
export function isPushConfigured(): boolean {
  if (configured !== null) return configured;
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  configured = Boolean(publicKey && privateKey);
  if (configured) {
    setVapidDetails(vapidSubject(), publicKey!, privateKey!);
  }
  return configured;
}

/** The public key the browser needs to create a subscription, or null. */
export function getVapidPublicKey(): string | null {
  return (
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() ||
    process.env.VAPID_PUBLIC_KEY?.trim() ||
    null
  );
}

/**
 * Send a notification payload to a single subscription. Never throws: transport
 * failures are reported in the result so the caller can prune dead endpoints.
 */
export async function sendPush(
  subscription: StoredPushSubscription,
  payload: Record<string, unknown>,
): Promise<PushSendResult> {
  if (!isPushConfigured()) {
    return { ok: false, gone: false, error: 'push_not_configured' };
  }

  const target: PushSubscription = {
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.p256dh, auth: subscription.auth },
  };

  try {
    const res = await sendNotification(target, JSON.stringify(payload), {
      TTL: 60 * 60 * 24, // keep for a day if the device is offline
    });
    return { ok: true, statusCode: res.statusCode, gone: false };
  } catch (err) {
    const statusCode = (err as WebPushError)?.statusCode;
    const gone = statusCode === 404 || statusCode === 410;
    return {
      ok: false,
      statusCode,
      gone,
      error: err instanceof Error ? err.message : 'push_send_failed',
    };
  }
}
