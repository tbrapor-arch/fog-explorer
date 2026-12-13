import test from 'node:test';
import assert from 'node:assert/strict';
import { FogMap } from '../js/fog.js';
import { components } from '../js/network.js';
import { enclosedAreas } from '../js/enclosed.js';
import { fetchWays, inGeometry } from '../js/streets.js';

function mark(fog, x, y) {
  const key = (x >> 6) * 65536 + (y >> 6);
  if (!fog.blocks.has(key)) fog.blocks.set(key, new Uint8Array(512));
  fog.blocks.get(key)[(y & 63) * 8 + ((x & 63) >> 3)] |= 128 >> (x & 7);
}

test('row joins match brute force across horizontal, vertical and diagonal block borders', () => {
  let seed = 43;
  const rand = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) >>> 16;
  for (const gap of [0, 1, 2, 3]) {
    const fog = new FogMap();
    for (let i = 0; i < 500; i++) mark(fog, 44 + rand() % 40, 44 + rand() % 40);
    mark(fog, 64, 256);
    const { n, xs, ys, root, size } = components(fog, gap);
    const remaining = new Set(root.keys());
    const visited = new Set();
    while (remaining.size) {
      const first = remaining.values().next().value;
      remaining.delete(first);
      const group = new Set([first]);
      for (const i of group) {
        for (const j of remaining) {
          if (Math.max(Math.abs(xs[i] - xs[j]), Math.abs(ys[i] - ys[j])) <= gap) {
            group.add(j);
            remaining.delete(j);
          }
        }
      }
      assert.equal(size.get(root[first]), group.size);
      assert.ok(!visited.has(root[first]));
      visited.add(root[first]);
      for (const i of group) assert.equal(root[i], root[first]);
    }
    assert.equal(visited.size, size.size);
    assert.equal(n, fog.countPixels());
  }
});

test('enclosed area is independent of block insertion order', () => {
  const fog = new FogMap();
  for (let i = 32; i <= 160; i++) {
    mark(fog, i, 32); mark(fog, i, 160); mark(fog, 32, i); mark(fog, 160, i);
  }
  const first = enclosedAreas(fog).comps[0];
  assert.ok(first.fogged > 0);
  fog.blocks = new Map([...fog.blocks].reverse());
  const second = enclosedAreas(fog).comps[0];
  assert.equal(first.enclosed, second.enclosed);
  assert.deepEqual(first.frontier, second.frontier);
});

test('latitude index preserves boundary rules, holes and disjoint polygons', () => {
  const ring = Array.from({length: 160}, (_, i) => {
    const angle = Math.PI * i / 80, r = i % 2 ? 10 : 8;
    return [r * Math.cos(angle), r * Math.sin(angle)];
  });
  const hole = [[-2,-2], [2,-2], [2,2], [-2,2]];
  const island = [[12,0], [15,0], [15,3], [12,3]];
  const geometry = { type: 'MultiPolygon', coordinates: [[ring, hole], [island]] };
  function reference(x, y, points) {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [a,b] = points[i], [c,d] = points[j];
      if ((b > y) !== (d > y) && x < (c-a)*(y-b)/(d-b)+a) hit = !hit;
    }
    return hit;
  }
  const compare = (x,y) => assert.equal(inGeometry(x,y,geometry),
    (reference(x,y,ring) && !reference(x,y,hole)) || reference(x,y,island));
  for (const p of [...ring, ...hole, ...island]) compare(...p);
  for (let i = -30; i <= 45; i++) for (let j = -30; j <= 30; j++) compare(i/3, j/3);
});

test('street fallback tries a mirror and stops after the first valid answer', async t => {
  const way = { type: 'way', nodes: [1,2], geometry: [] };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => ++calls === 1 ?
    new Response(null, {status:503}) : Response.json({elements:[way]}));
  assert.deepEqual(await fetchWays([48,2,49,3]), [way]);
  assert.equal(calls, 2);
});
