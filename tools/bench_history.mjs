// Synthetic connected street grid, no personal traces. Run via node tools/bench_history.mjs.
import { FogMap } from '../js/fog.js';
import { components, largestNetworks } from '../js/network.js';
import { enclosedAreas } from '../js/enclosed.js';
import assert from 'node:assert/strict';

const fog = new FogMap();
const width = Number(process.argv[2] || 80);
for (let x = 0; x < width; x++) for (let y = 0; y < width; y++) {
  const block = new Uint8Array(512);
  for (let i = 0; i < 64; i++) {
    if (i % 32 === 0) block.fill(255, i * 8, i * 8 + 8);
    else block[i * 8] = block[i * 8 + 4] = 128;
  }
  fog.blocks.set((33100 + x) * 65536 + 22500 + y, block);
}
const start = performance.now();
const comps = components(fog);
assert.equal(comps.n, fog.countPixels());
assert.equal(comps.size.size, 1);
const split = performance.now();
const network = largestNetworks(fog, { comps });
const areas = enclosedAreas(fog, { comps });
assert.equal(network.comps[0].pixels, comps.n);
assert.ok(areas.comps[0].enclosed > 0);
console.log({pixels: comps.n, componentsMs: Math.round(split - start),
  totalMs: Math.round(performance.now() - start), maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  enclosed: areas.comps[0].enclosed});
