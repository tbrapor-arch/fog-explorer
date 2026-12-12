import assert from 'node:assert/strict';
import test from 'node:test';
import { Graph, routesLoop } from '../js/route.js';

function graph(edges) {
  const nodes = new Map(), segs = [];
  for (const [a, b, len] of edges) {
    for (const v of [a, b]) nodes.set(v, [v % 10, Math.floor(v / 10)]);
    segs.push({ a, b, len, done: false, w: 0 });
  }
  return new Graph({ nodes, segs, ways: [{ hw: 'residential' }] });
}
const square = [[0, 1, 500], [1, 11, 500], [11, 10, 500], [10, 0, 500]];

test('one square, one result even if the orientation changes', () => {
  const g = graph(square);
  const routes = routesLoop(g, 0, 2000);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].len, 2000);
  assert.equal(routes[0].repeated, 0);
  assert.equal(routesLoop(g, 0, 2200).length, 1);
  assert.equal(routesLoop(g, 0, 3000).length, 0);
});

test('a necessary access road counts twice for length, once for discovery', () => {
  const [route] = routesLoop(graph([[2, 0, 200], ...square]), 0, 2400);
  assert.equal(route.len, 2400);
  assert.equal(route.repeated, 200);
  assert.equal(route.fresh, 2200);
});

test('no fake loop on a dead end or isolated start', () => {
  assert.deepEqual(routesLoop(graph([[0, 1, 500], [1, 2, 500]]), 0, 2000), []);
  assert.deepEqual(routesLoop(graph([]), -1, 2000), []);
});

test('varied, closed and continuous routes through a mixed street grid', () => {
  const edges = [];
  for (let i = 0; i < 100; i++) {
    if (i % 10 < 9) edges.push([i, i + 1, 250]);
    if (i < 90) edges.push([i, i + 10, 250]);
  }
  const g = graph(edges), start = g.idx.get(44);
  g.segs.forEach((s, i) => { s.done = i % 3 === 0; });
  const routes = routesLoop(g, start, 4000);
  assert.equal(routes.length, 3);
  for (const r of routes) {
    assert.equal(r.len, 4000);
    assert.deepEqual(r.coords[0], g.coords[start]);
    assert.deepEqual(r.coords.at(-1), r.coords[0]);
    assert.equal(r.coords.length, r.segs.length + 1);
    r.segs.forEach((si, i) => {
      const s = g.segs[si];
      assert.deepEqual(new Set(r.coords.slice(i, i + 2)), new Set([g.net.nodes.get(s.a), g.net.nodes.get(s.b)]));
    });
    assert.equal(r.fresh, new Set(r.segs.filter(i => !g.segs[i].done)).size * 250);
  }
});
