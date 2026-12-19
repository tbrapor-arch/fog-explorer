import assert from 'node:assert/strict';

import {FogMap,WORLD} from '../js/fog.js';
global.self={location:{href:'https://example.test/'}};
const data=await import('../js/data.js');
await import('../js/worker.js');
// Synthetic contours and streets keep this integration test independent of external services.
const raw={features:'cw es wc so is sk tp no yl tm tw st kwt ssp ytm kc wts kt'.split(' ').map((id,i)=>{
  const w=114.15+i*.02;
  return {properties:{id,name:id==='wc'?'Wan Chai':id},geometry:{type:'Polygon',
    coordinates:[[[w,22.27],[w+.018,22.27],[w+.018,22.30],[w,22.30],[w,22.27]]]}};
})};
const f=new FogMap(),lon=114.158,lat=22.282;
let x=Math.floor((180+lon)/360*WORLD),y=Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*WORLD/2);
let bits=new Uint8Array(512);bits[(y%64)*8+((x%64)>>3)]=128>>(x&7);f.blocks.set((x>>6)*65536+(y>>6),bits);
const ways=[];
for(let i=0;i<9;i++)for(let j=0;j<9;j++)for(const [a,b] of [[1,0],[0,1]]){
const id=i*100+j+1;
ways.push({id:ways.length+1,type:'way',nodes:[id,id+a*100+b],geometry:[[i,j],[i+a,j+b]].map(([u,v])=>({lon:lon+u*.001,lat:lat+v*.001})),tags:{name:'Street '+id,highway:'residential'}})
}
const requests=[];
global.fetch=async(url,opt)=>{
requests.push(url);
if(url.includes('raw.githubusercontent'))return {ok:true,json:async()=>raw};
if(!url.includes('overpass'))throw Error(url);
return {ok:true,json:async()=>({elements:ways})}
};
async function call(fn,arg){let result;global.postMessage=m=>{if(!m.prog)result=m};await self.onmessage({data:{id:1,fn,arg}});if(result.err)throw Error(result.err);return result.ok}
await call('init',{base:'https://example.test/',hk:true});await call('setFog',f.serialize());
assert.equal(data.regionKey('recents'),'hk:recents');
assert.equal(await data.getManifest(),null);
assert.equal((await data.loadCommunes()).length,18);
assert.equal((await data.searchCommunes('灣仔'))[0].code,'wc');
assert.equal((await data.searchCommunes('wan chai'))[0].code,'wc');
assert.equal((await data.communeAt(lon,lat)).code,'cw');
assert((await call('touched')).cw>0);
const {geom,bbox}=await data.communeByCode('cw');
const a=await call('analyze',{code:'cw',geom,bbox,radius:2});
const b=await call('stats',{code:'cw',radius:2});
assert(a.roads.total>0);assert.equal(a.roads.total,b.km);assert.equal(a.roads.done/a.roads.total,b.p);
console.log('district OK',a.roads);
for(const mode of ['ab','loop','com']){
const r=await call('route',{mode,from:[lon,lat],to:[lon+.006,lat+.004],target:2000,comBudget:2500,toStation:false,geom,comName:'Central',bbox:[22.28,114.157,22.293,114.169],charm:false,radius:2});
assert(r.length>0);console.log(mode,r[0].len)
}
assert(!requests.some(u=>u.includes('example.test')));console.log('OK');
