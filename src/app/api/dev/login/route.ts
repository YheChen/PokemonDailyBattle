/**
 * POST /api/dev/login {name}: signs in as a local test player without OAuth, for trying accounts on a laptop.
 * Answers 404 unless the server runs under `next dev` with DEV_LOGIN=1 and the request is for localhost, so it
 * can never work on a deployment (production builds always run with NODE_ENV=production).
 */
import { testUtils } from 'better-auth/plugins';
import { normalizeDisplayName } from '@/lib/account/displayName';
import { createAuth, devLoginEnabled, type Auth } from '@/lib/server/auth';
import { getPool } from '@/lib/server/db';
import { checkWriteRequest, readJsonBody } from '@/lib/server/http';

interface DevTestHelpers {
  createUser(overrides: { email: string; name: string; emailVerified: boolean }): { id: string };
  saveUser(user: { id: string }): Promise<{ id: string }>;
  login(opts: { userId: string }): Promise<{ cookies: { name: string; value: string; path: string; expires?: number }[] }>;
}

let devAuth: Auth | null = null;

function isLocalRequest(request: Request): boolean {
  const host = new URL(request.url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export async function POST(request: Request): Promise<Response> {
  if (!devLoginEnabled() || !isLocalRequest(request)) return new Response('Not found', { status: 404 });
  const refused = checkWriteRequest(request);
  if (refused) return refused;
  const pool = await getPool();
  if (!pool || !process.env.BETTER_AUTH_SECRET) return Response.json({ error: 'Set DATABASE_URL and BETTER_AUTH_SECRET.' }, { status: 503 });
  const read = await readJsonBody(request);
  const check = normalizeDisplayName(read.ok ? (read.body as { name?: unknown } | null)?.name : null);
  const name = check.ok ? check.name : 'Dev Player';
  const email = `dev-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'player'}@localhost.test`;

  devAuth ??= createAuth(pool, process.env, [testUtils()]) as unknown as Auth;
  const test = ((await devAuth.$context) as unknown as { test: DevTestHelpers }).test;
  const existing = await pool.query<{ id: string }>('SELECT id FROM "user" WHERE email = $1', [email]);
  const userId = existing.rows[0]?.id ?? (await test.saveUser(test.createUser({ email, name, emailVerified: true }))).id;
  const { cookies } = await test.login({ userId });

  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  for (const c of cookies) {
    const expires = c.expires ? `; Expires=${new Date(c.expires * 1000).toUTCString()}` : '';
    headers.append('Set-Cookie', `${c.name}=${c.value}; Path=${c.path || '/'}; HttpOnly; SameSite=Lax${expires}`);
  }
  return new Response(JSON.stringify({ ok: true, name }), { status: 200, headers });
}
