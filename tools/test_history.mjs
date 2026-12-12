import test from 'node:test';
import assert from 'node:assert/strict';
import { FogMap, fogFromSnapshot } from '../js/fog.js';
import { components, largestNetworks } from '../js/network.js';
import { deflateSync } from 'node:zlib';

test('partial, malformed and empty snapshots cannot replace traces', async () => {
  const tile = new Uint8Array(32768 + 515);
  tile[0] = tile[32768] = 1;
  const file = raw => ({ async: () => deflateSync(raw) });
  const load = files => fogFromSnapshot(null, { loadAsync: () => ({ files }) });
  const valid = { 'Model/*/abcdlee': file(tile) };
  assert.equal((await load(valid)).countPixels(), 1);
  await assert.rejects(load({ ...valid, 'Model/*/abcdhee': file(new Uint8Array([1])) }), /1 sur 2/);
  await assert.rejects(load({ ...valid, 'Model/*/abcdhee': { async: () => new Uint8Array() } }), /1 sur 2/);
  await assert.rejects(load({ 'Model/*/abcdlee': file(new Uint8Array(32768)) }), /Aucune donnée/);
});

test('row extrema preserve exact endpoints, isolated pixels and component sizes', () => {
  const fog = new FogMap();
  const b = new Uint8Array(512);
  b.fill(255, 0, 8);
  b[40] = 128;
  fog.blocks.set(20000 * 65536 + 22000, b);
  const c = components(fog);
  assert.deepEqual([...c.size.values()], [64, 1]);
  const { comps } = largestNetworks(fog, { comps: c });
  assert.equal(comps[0].pixels, 64);
  assert.equal(comps[1].dist, 0);
  assert.equal(Math.abs(comps[0].a[0] - comps[0].b[0]), 63 * 360 / 4194304);
});
