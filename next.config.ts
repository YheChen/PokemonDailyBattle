import path from 'node:path';
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactStrictMode: true,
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
