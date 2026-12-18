/** Better Auth endpoints (sign-in, OAuth callbacks, session, sign-out). 404 when accounts are not configured. */
import { getAuth } from '@/lib/server/auth';

async function handle(request: Request): Promise<Response> {
  const auth = await getAuth();
  if (!auth) return Response.json({ error: 'Accounts are not configured on this server.' }, { status: 404 });
  return auth.handler(request);
}

export const GET = handle;
export const POST = handle;
