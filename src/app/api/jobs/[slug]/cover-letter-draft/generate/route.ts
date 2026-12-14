import { protectedRoute } from '@/lib/http/protected-route';
import { checkRateLimitDistributed } from '@/lib/shared/rate-limit';
import { generateCoverLetter } from '@/lib/cover-letters/generator';
import {
  CoverLetterError,
  GenerateCoverLetterRequestSchema,
} from '@/lib/cover-letters/types';

export const runtime = 'nodejs';
export const maxDuration = 90;

const STAGE_MESSAGES = {
  preparing: 'Loading verified profile...',
  drafting: 'Drafting grounded cover letter...',
  verifying: 'Verifying facts against resume...',
  cached: 'Loaded cached draft...',
} as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  return protectedRoute(request, async (profile) => {
    const { slug } = await context.params;
    if (!slug || !slug.trim()) {
      return Response.json({ error: 'Job identifier is required.' }, { status: 400 });
    }

    const rate = await checkRateLimitDistributed(`cover-letter-gen:${profile.id}`, {
      windowMs: 60_000,
      max: 15,
    });
    if (!rate.allowed) {
      return Response.json(
        { error: 'Too many generation requests. Please wait a moment and try again.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(rate.resetInMs / 1000)) } },
      );
    }

    const body = GenerateCoverLetterRequestSchema.parse(await request.json());
    const wantsStream = request.headers.get('accept')?.includes('text/event-stream') ?? false;

    if (!wantsStream) {
      try {
        return await generateCoverLetter(profile.id, body, { signal: request.signal });
      } catch (error) {
        if (error instanceof CoverLetterError) {
          return Response.json({ error: error.message, code: error.code }, { status: error.status });
        }
        throw error;
      }
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const writeEvent = (event: string, data: unknown) => {
          if (closed) return;
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        };
        const heartbeat = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            // Stream closed
          }
        }, 4000);

        const finish = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          try {
            controller.close();
          } catch {
            // Already closed
          }
        };

        void generateCoverLetter(profile.id, body, {
          signal: request.signal,
          onStage: (stage) => {
            writeEvent('status', { stage, message: STAGE_MESSAGES[stage] });
          },
        })
          .then((result) => {
            writeEvent('result', result);
            finish();
          })
          .catch((error) => {
            if (error instanceof CoverLetterError) {
              writeEvent('error', {
                error: error.message,
                code: error.code,
                status: error.status,
              });
            } else {
              writeEvent('error', {
                error: 'Unable to generate cover letter right now. Please try again.',
                code: 'PROVIDER_ERROR',
                status: 502,
              });
            }
            finish();
          });
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  });
}
