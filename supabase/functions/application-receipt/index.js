const DEFAULT_PROD_RECEIPT_ENDPOINT = 'https://www.nextkinhr.com/api/webhooks/application-submitted';
const maxBodyBytes = 2 * 1024 * 1024;
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

function readEnv(name) {
  try {
    return typeof Deno !== 'undefined' && Deno.env ? Deno.env.get(name) : undefined;
  } catch {
    return undefined;
  }
}

export function resolveReceiptEndpoint() {
  const configured =
    readEnv('NEXTKINHR_RECEIPT_WEBHOOK_URL') || readEnv('APPLICATION_RECEIPT_ENDPOINT') || '';
  const environment = (
    readEnv('NEXTKINHR_ENV') ||
    readEnv('ENVIRONMENT') ||
    readEnv('VERCEL_ENV') ||
    'production'
  )
    .trim()
    .toLowerCase();
  const allowLocal = readEnv('ALLOW_LOCAL_RECEIPT_ENDPOINT') === 'true';

  const raw = configured.trim() || (environment === 'production' ? DEFAULT_PROD_RECEIPT_ENDPOINT : '');
  if (!raw) return null;

  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) return null;
    const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol === 'https:') return parsed.toString();
    if (parsed.protocol === 'http:' && isLocalHost && allowLocal) return parsed.toString();
    return null;
  } catch {
    return null;
  }
}

async function readReceipt(request) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBodyBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function handleApplicationReceipt(
  request,
  forward = fetch,
  endpoint = resolveReceiptEndpoint()
) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  const fail = (error, status) => Response.json({ error }, { status, headers });
  if (request.method !== 'POST') return fail('Method not allowed.', 405);
  const authorization = request.headers.get('authorization') ?? '';
  // The portal authenticates this opaque pairing token, verifies candidate ownership,
  // and performs the atomic write before acknowledging the receipt.
  if (!/^Bearer [A-Za-z0-9_-]{20,128}$/.test(authorization)) {
    return fail('A paired extension credential is required.', 401);
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return fail('Expected a JSON application receipt.', 415);
  }
  if (Number(request.headers.get('content-length')) > maxBodyBytes) {
    return fail('Application receipt is too large.', 413);
  }
  if (!endpoint) {
    return fail('Application receipt forwarding endpoint is not configured for this environment.', 500);
  }

  try {
    const body = await readReceipt(request);
    if (!body) return fail('Application receipt is too large.', 413);
    if (!body.byteLength) return fail('Expected a JSON application receipt.', 400);
    const result = await forward(endpoint, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!result.headers.get('content-type')?.includes('application/json')) {
      return fail('Application receipt service is unavailable.', 502);
    }
    return new Response(result.body, {
      status: result.status,
      headers: { ...headers, 'Content-Type': 'application/json' },
    });
  } catch {
    return fail('Application receipt service is unavailable.', 502);
  }
}

if (typeof Deno !== 'undefined') Deno.serve((request) => handleApplicationReceipt(request));
