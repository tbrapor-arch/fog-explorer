// Fixed 100 x 100 synthetic street grid. No personal data or network requests.
import * as routing from '../js/route.js';
const nodes = new Map(), segs = [], width = 100;
for (let i = 0; i < width * width; i++) {
  nodes.set(i, [2.30 + (i % width) / 1000, 48.80 + Math.floor(i / width) / 1500]);
  for (const step of [1, width]) {
    if (step === 1 ? i % width === width - 1 : i >= width * (width - 1)) continue;
    segs.push({ a: i, b: i + step, len: 74, w: 0, done: i % 4 === 0 });
  }
}
const g = new routing.Graph({ nodes, segs, ways: [{ hw: 'residential' }] });
const stations = [...nodes.values()].filter((_, i) => i % 83 === 0);
for (let i = 0; i < 9; i++) {
  const t = performance.now();
  const nearest = g.stationIndex?.() || ((x,y) => g.nearest(x,y));
  const ends = stations.map(([x,y]) => nearest(x+.0002,y+.0001).node);
  const mid = performance.now();
  const opts = { ends, inArea: () => true };
  const shared = routing.prepareCommune?.(g,5050,ends);
  const lengths = [4800,8000].map(budget => routing.routeCommune(g,5050,{ ...opts, budget, shared })?.len);
  console.log({ stations: Math.round(mid-t), routes: Math.round(performance.now()-mid), lengths });
}
