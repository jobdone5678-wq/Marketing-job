import { type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export default proxy;

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|site\\.webmanifest$|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
