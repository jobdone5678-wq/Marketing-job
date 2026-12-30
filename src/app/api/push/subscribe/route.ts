import { NextResponse } from 'next/server';
import { database, CaptureError } from '@/lib/db/admin';
import { protectedRoute } from '@/lib/http/protected-route';
import { getVapidPublicKey } from '@/lib/push/web-push';
import { z } from 'zod';

export const runtime = 'nodejs';

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
});

/** Readiness probe: whether push is available on this deployment + the public key. */
export async function GET() {
  const vapidPublicKey = getVapidPublicKey();
  return NextResponse.json({ enabled: Boolean(vapidPublicKey), vapidPublicKey });
}

export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const body = (await request.json().catch(() => null)) as { subscription?: unknown } | null;
    const parsed = subscriptionSchema.safeParse(
      body && typeof body === 'object' && 'subscription' in body ? body.subscription : body,
    );
    if (!parsed.success) {
      throw new CaptureError('Invalid push subscription payload.', 400);
    }

    const userAgent = request.headers.get('user-agent')?.slice(0, 400) ?? null;
    const db = database();
    const { error } = await db.from('push_subscriptions').upsert(
      {
        user_id: profile.id,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        user_agent: userAgent,
        last_used_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,endpoint' },
    );
    if (error) {
      throw new CaptureError('Could not store the push subscription.', 500);
    }
    return { ok: true };
  });
}

export async function DELETE(request: Request) {
  return protectedRoute(request, async (profile) => {
    const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : null;

    const db = database();
    let query = db.from('push_subscriptions').delete().eq('user_id', profile.id);
    if (endpoint) query = query.eq('endpoint', endpoint);
    const { error } = await query;
    if (error) {
      throw new CaptureError('Could not remove the push subscription.', 500);
    }
    return { ok: true };
  });
}
