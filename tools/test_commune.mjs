import test from 'node:test';
import assert from 'node:assert/strict';
import { Graph, routesAB, prepareCommune, routeCommune } from '../js/route.js';

function streets() {
  return new Graph({
    nodes: new Map([[0,[2,48]], [1,[2.005,48]], [2,[2.0025,48.002]]]),
    ways: [{ hw:'primary' }, { hw:'footway' }],
    segs: [{ a:0,b:1,len:400,w:0 }, { a:0,b:2,len:260,w:1 }, { a:2,b:1,len:260,w:1 }]
  }, { charm:true });
}

test('commune budgets are real metres even with scenic weighting', () => {
  const g = streets(), ends = [1], shared = prepareCommune(g, 0, ends);
  for (const [budget, expected] of [[300,null], [450,400], [520,520], [400,400]]) {
    const opts = { budget, ends, inArea: () => true };
    const route = routeCommune(g, 0, { ...opts, shared });
    assert.equal(route && route.len, expected);
    assert.deepEqual(route, routeCommune(g, 0, opts));
  }
});

test('same snapped endpoints produce no A to B route', () => {
  assert.deepEqual(routesAB(streets(), 1, 1), []);
});

test('station index matches exhaustive search and respects distance cutoff', () => {
  const g = streets(), nearest = g.stationIndex();
  for (let i = -10; i <= 10; i++) {
    const x = 2.0025 + i * .00045, y = 48 + i * .00035;
    assert.deepEqual(nearest(x,y), g.nearest(x,y));
  }
  assert.equal(nearest(2,49,250).node, -1);
});
