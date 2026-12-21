import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeTile, buildNetwork, summarize} from '../js/streets.js';

test('Interior lengths stay visible but never enter coverage or routing',()=>{
  const tile={h:['service','footway'],n:['Allée','Voie extérieure'],w:[
    [1,0,0,'',[1,1,1],[200000,4880000,50,0,50,0],[1]],
    [2,0,1,'',[4,1],[200000,4880100,100,0]],
    [3,1,-1,'',[6,1],[200000,4880200,100,0],[0]]
  ]};
  const ways=decodeTile(tile,[48,1,49,3]);
  const fog={near:(x,y)=>y<48.8005 && x>2.0006};
  const map=buildNetwork(ways,fog,{display:true});
  const routing=buildNetwork(ways,fog);
  assert.equal(map.segs.length,4);
  assert.equal(routing.segs.length,2);
  assert.ok(map.segs[1].frac>0 && map.segs[1].frac<1);
  const st=summarize(map);
  assert.equal(st.roads.done,0);
  assert.deepEqual(st.roads,summarize(routing).roads);
  assert.equal(st.paths.total,0);
  assert.equal(st.cemeteryPaths,map.segs[3].len);
  assert.equal(st.cemeteryRoads,map.segs[1].len);
  assert.equal(st.byName.get('Voie extérieure').total,map.segs[2].len);
});
