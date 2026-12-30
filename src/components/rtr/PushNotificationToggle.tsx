'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bell, BellOff, BellRing, Loader2 } from 'lucide-react';

type State = 'loading' | 'unsupported' | 'unavailable' | 'blocked' | 'off' | 'on';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

/**
 * Lets the signed-in user turn on browser push for RTR follow-up reminders.
 * Degrades quietly: hidden when the browser can't do push, and shows a clear
 * "not configured" state when the deployment has no VAPID keys yet.
 */
function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function PushNotificationToggle() {
  // Lazy initializer runs on the client at mount: both 'loading' and 'unsupported'
  // render null, so there is no hydration mismatch and the effect never needs a
  // synchronous setState.
  const [state, setState] = useState<State>(() => (pushSupported() ? 'loading' : 'unsupported'));
  const [busy, setBusy] = useState(false);
  const [vapidKey, setVapidKey] = useState<string | null>(null);

  const supported = pushSupported();

  const refresh = useCallback(async () => {
    if (!supported) return;
    try {
      const res = await fetch('/api/push/subscribe', { cache: 'no-store' });
      const data = (await res.json().catch(() => ({}))) as {
        enabled?: boolean;
        vapidPublicKey?: string | null;
      };
      if (!data.enabled || !data.vapidPublicKey) {
        setState('unavailable');
        return;
      }
      setVapidKey(data.vapidPublicKey);

      if (Notification.permission === 'denied') {
        setState('blocked');
        return;
      }
      const reg = await navigator.serviceWorker.getRegistration();
      const existing = reg ? await reg.pushManager.getSubscription() : null;
      setState(existing ? 'on' : 'off');
    } catch {
      setState('unavailable');
    }
  }, [supported]);

  useEffect(() => {
    void Promise.resolve().then(() => refresh());
  }, [refresh]);

  const enable = useCallback(async () => {
    if (!vapidKey) return;
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
      });
      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      setState(res.ok ? 'on' : 'off');
    } catch {
      setState('off');
    } finally {
      setBusy(false);
    }
  }, [vapidKey]);

  const disable = useCallback(async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const subscription = reg ? await reg.pushManager.getSubscription() : null;
      if (subscription) {
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        await subscription.unsubscribe();
      }
      setState('off');
    } catch {
      setState('off');
    } finally {
      setBusy(false);
    }
  }, []);

  if (state === 'loading' || state === 'unsupported') return null;

  const base =
    'inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-1.5 text-[13px] font-medium transition disabled:opacity-60';

  if (state === 'unavailable') {
    return (
      <span
        className={`${base} border-border text-muted-foreground cursor-default`}
        title="Browser notifications are not configured on this deployment yet."
      >
        <BellOff className="size-3.5" />
        Reminders unavailable
      </span>
    );
  }

  if (state === 'blocked') {
    return (
      <span
        className={`${base} border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-400`}
        title="You blocked notifications for this site. Re-enable them in your browser's site settings."
      >
        <BellOff className="size-3.5" />
        Notifications blocked
      </span>
    );
  }

  if (state === 'on') {
    return (
      <button
        type="button"
        onClick={disable}
        disabled={busy}
        className={`${base} border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400`}
        title="Browser follow-up reminders are on. Click to turn off on this device."
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <BellRing className="size-3.5" />}
        Reminders on
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={enable}
      disabled={busy}
      className={`${base} border-border bg-background text-foreground hover:bg-muted`}
      title="Get RTR follow-up reminders as browser notifications on this device."
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Bell className="size-3.5" />}
      Enable reminders
    </button>
  );
}
