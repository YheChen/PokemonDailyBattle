import { buildServiceWorker } from '@/lib/pwa/serviceWorker';

// Prerendered by `next build`: the script embeds that build's asset list (src/lib/pwa/serviceWorker.ts).
// next.config.ts sets its caching headers.
export const dynamic = 'force-static';

export async function GET(): Promise<Response> {
  return new Response(await buildServiceWorker(), {
    headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
  });
}
