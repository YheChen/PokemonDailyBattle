/**
 * Turbopack loader (see `turbopack.rules` in next.config.ts): replaces `@pkmn/sim`'s learnset and
 * event-legality data modules with empty tables in browser bundles.
 *
 * `@pkmn/sim/build/esm/sim/dex.mjs` imports every learnset file statically (about 7 MB of source:
 * Gen 9 plus the Gen 2, 6, 8, BDSP and Legends mods). Only the team validator and the Challenge Cup /
 * Hackmons generators read that data; a battle and `@pkmn/randoms`' `randomSet` never do. The browser
 * gets its learnsets from `@pkmn/dex` (lazily loaded), so the sim's copy is dead weight there.
 *
 * Node (vitest, scripts) and server bundles are not affected: the rule is limited to the `browser`
 * condition, so the trainer validator and the tests keep the real data.
 */
module.exports = function simLearnsetStubLoader(source) {
  const name = /^\s*export const Legality\b/.test(source) ? 'Legality' : 'Learnsets';
  return `// Stubbed for the browser by scripts/turbopack/sim-learnset-stub-loader.cjs\nexport const ${name} = {};\n`;
};
