// Run with a local copy of the published data/communes.json.gz, no real traces.
import fs from 'node:fs';
import { FogMap, lonLatToPx } from '../js/fog.js';
import { performance } from 'node:perf_hooks';

const limits = fs.readFileSync(process.argv[2]);
const base = 'https://example.invalid/';
globalThis.self = globalThis;
globalThis.location = { href: base };
globalThis.fetch = async url => {
  if (url === base + 'data/manifest.json') return Response.json({ date: 'test', communes: { date: 'test' } });
  if (url === base + 'data/communes.json.gz') return new Response(limits);
  throw new Error('Unexpected request: ' + url);
};
await import('../js/worker.js');
async function call(fn, arg) {
  let response;
  globalThis.postMessage = result => { response = result; };
  await self.onmessage({ data: { id: 1, fn, arg } });
  if (response.err) throw new Error(response.err);
  return response.ok;
}
await call('init', { base });
const fog = new FogMap();
const [x, y] = lonLatToPx(2.3522, 48.8566).map(v => Math.floor(v / 64));
for (let i = -40; i < 40; i++) for (let j = -40; j < 40; j++) {
  const block = new Uint8Array(512);
  for (let k = 0; k < 64; k++) {
    if (k % 32 === 0) block.fill(255, k * 8, k * 8 + 8);
    else block[k * 8] = block[k * 8 + 4] = 128;
  }
  fog.blocks.set((x + i) * 65536 + y + j, block);
}
let reference;
for (let i = 0; i < 4; i++) {
  await call('setFog', fog.serialize());
  const start = performance.now();
  const counts = await call('touched');
  const ms = Math.round(performance.now() - start);
  if (i && JSON.stringify(counts) !== reference) throw new Error('Counts changed');
  reference = JSON.stringify(counts);
  console.log({ run: i, ms, communes: Object.keys(counts).length, samples: Object.values(counts).reduce((a,b) => a+b, 0) });
}
