import test from 'node:test';
import assert from 'node:assert/strict';
import { FogMap, lonLatToPx } from '../js/fog.js';
import { changes, previous, compareImport, points, group, distance } from '../js/journal.js';

function mark(f,lon,lat) {
  const [x,y]=lonLatToPx(lon,lat).map(Math.floor);
  const k=(x>>6)*65536+(y>>6);
  const b=f.blocks.get(k)||new Uint8Array(512);
  b[(y&63)*8+((x&63)>>3)] |= 128>>(x&7);
  f.blocks.set(k,b);
}
function town(code,x,y) {
  const ring=[[x-.001,y-.001],[x+.009,y-.001],[x+.009,y+.009],[x-.001,y+.009],[x-.001,y-.001]];
  return {code,nom:code,bbox:[y-.001,x-.001,y+.009,x+.009],geom:{type:'Polygon',coordinates:[ring]}};
}
test('An identical import is silent. Changed and removed blocks restore exactly.',()=>{
  const a=new FogMap(),b=new FogMap();
  mark(a,2.4,48.8); mark(a,2.7,48.7); mark(b,2.4003,48.8);mark(b,2.5,48.75);
  assert.deepEqual(changes(a,a),[]);
  assert.deepEqual(changes(null,a),[]);
  assert.deepEqual(previous(b,changes(a,b)).blocks,a.blocks);
  assert.equal(points({done:270,total:1000,gain:30}),'+3 pts → 27 %');
  assert.equal(distance(50000),'+50 km');
});
for (const hk of [false,true]) test(hk?'HK districts':'IDF towns',async()=>{
  const x=hk?114.16:2.33, y=hk?22.27:48.82;
  const codes=hk?['cw','es','ytm']:['94001','94002','92001'];
  const list=codes.map((c,i)=>town(c,x+i*.04,y));
  const old=new FogMap(),now=new FogMap();
  for(let i=0;i<3;i++) for(let j=0;j<=30;j++) {
    mark(now,x+.04*i+j*.00005,y);
    if(i===1) mark(old,x+.04*i+j*.00005,y);
  }
  const data={loadCommunes:async()=>list,regionKey:x=>x,mapVersion:()=>1,
    getWays:async ([s,w],_,code)=>{
      const a=w+.001, len=code===codes[1]?.003:.001;
      return ['residential','footway'].map((highway,i)=>({nodes:[1+i*2,2+i*2],tags:{highway},
        geometry:[{lon:a,lat:y},{lon:a+len,lat:y}]}));
    }};
  const job={diff:changes(old,now),hk,radius:2};
  const r=await compareImport(job,now,data,()=>{},new AbortController().signal);
  assert.equal(r.results.length,2);
  assert.equal(Object.keys(r.totals).length,2);
  const dept=r.totals[group(codes[0],hk)];
  assert(Math.abs(dept.gain/dept.total-.25)<.00001);
  assert.equal(dept.gain,r.computed[codes[0]].gain);
  assert(dept.done>dept.gain);
  data.getWays=async()=>{throw Error('offline')};
  await assert.rejects(compareImport(job,now,{...data,loadCommunes:async()=>[...list,town('93001',x,y)]},()=>{},new AbortController().signal));
});
