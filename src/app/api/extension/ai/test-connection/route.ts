import { testAiConnection, testConnectionOptions } from '@/lib/ai/test-connection';

export const runtime = 'nodejs';

export function OPTIONS(request: Request) {
  return testConnectionOptions(request);
}

export async function POST(request: Request) {
  return testAiConnection(request);
}
