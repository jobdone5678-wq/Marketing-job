import {
  OPTIONS as handleOPTIONS,
  GET as handleGET,
  POST as handlePOST,
  PUT as handlePUT,
  PATCH as handlePATCH,
  DELETE as handleDELETE,
} from '@/lib/v1/me/answer-bank';

export const runtime = 'nodejs';

// Optional: VM-based unit tests load this module with a fixed dependency map.
// When route timing is not provided, responses skip Server-Timing.
function routeTimingModule(): typeof import('@/lib/http/route-timing') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@/lib/http/route-timing') as typeof import('@/lib/http/route-timing') | undefined;
    return mod && mod.ROUTE_TIMING_READY === true && typeof mod.withRouteTiming === 'function' ? mod : null;
  } catch {
    return null;
  }
}

export function OPTIONS(request: Request) {
  return handleOPTIONS(request);
}

export function GET(request: Request) {
  const timing = routeTimingModule();
  return timing ? timing.withRouteTiming(() => handleGET(request)) : handleGET(request);
}

export function POST(request: Request) {
  return handlePOST(request);
}

export function PUT(request: Request) {
  return handlePUT(request);
}

export function PATCH(request: Request) {
  return handlePATCH(request);
}

export function DELETE(request: Request) {
  return handleDELETE(request);
}
