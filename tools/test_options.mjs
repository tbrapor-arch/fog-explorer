import test from 'node:test';
import assert from 'node:assert/strict';
import { configureStats, buildNetwork, summarize } from '../js/streets.js';

test('paths and cemeteries intersect, with identical map and batch distances',()=>{
  const ways = ['residential','footway','pedestrian','path'].map((highway,i)=>({
    tags:{highway,name:'Test'},nodes:[1,2],cemetery:i>=2?[0]:[],
    geometry:[{lon:2,lat:48},{lon:2.001,lat:48}]
  }));
  const fog = {near:x=>x<2.0005};
  const base = summarize(buildNetwork(ways.slice(0,1),fog)).roads;
  for (const paths of [false,true]) for (const sites of [false,true]) {
    configureStats({paths,sites});
    for (const opts of [{display:true},{stats:true}]) {
      const r = summarize(buildNetwork(ways,fog,opts)).roads;
      const n = (1+Number(paths))*(1+Number(sites));
      for (const k of ['total','done']) assert.ok(Math.abs(r[k]-n*base[k])<1e-6);
    }
    assert.equal(buildNetwork(ways,fog).segs.length,2);
  }
  configureStats();
});
