import path from 'node:path';
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactStrictMode: true,
  async headers() {
    return [
      {
        // The service worker (src/app/sw.js/route.ts) must always be revalidated so new deploys reach players.
        // Its fetches go to this origin and the Showdown sprite CDN only.
        source: '/sw.js',
        headers: [
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Security-Policy', value: "default-src 'self'; connect-src 'self' https://play.pokemonshowdown.com" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
    ];
  },
  images: {
    remotePatterns: [{ protocol: 'https', hostname: 'play.pokemonshowdown.com' }, { protocol: 'https', hostname: 'raw.githubusercontent.com' }],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
      // @pkmn/sim imports ~7 MB of learnset/legality data that only its team validator reads. Battles and
      // randomSet() never touch it, so browser bundles (pages and the engine worker) get empty tables.
      // See scripts/turbopack/sim-learnset-stub-loader.cjs.
      "**/@pkmn/sim/build/esm/data/**/{learnsets,legality}.mjs": {
        condition: 'browser',
        loaders: [path.join(process.cwd(), 'scripts/turbopack/sim-learnset-stub-loader.cjs')],
      },
    },
  },
};

export default nextConfig;
