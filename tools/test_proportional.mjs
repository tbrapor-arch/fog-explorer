import test from 'node:test';
import assert from 'node:assert/strict';
import {buildNetwork,credit,spans} from '../js/streets.js';
import {Graph} from '../js/route.js';

for (const pattern of ['00000','10000','11010','11111']) {
  test('Proportional coverage and bidirectional routing '+pattern,()=>{
    let i=0;
    const net=buildNetwork([{id:1,tags:{name:'A',highway:'residential'},nodes:[1,2],
      geometry:[{lon:2,lat:48},{lon:2.00043,lat:48}]}],{near:()=>pattern[i++]==='1'});
    const s=net.segs[0], ratio=pattern.replaceAll('0','').length/5;
    const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-8);
    assert.equal(i,5);
    close(credit(s),s.len*ratio);
    assert.equal(s.done,pattern==='11111');
    let blue=0;
    spans(s,[0,0],[1,0],(a,b,covered)=>{if(covered)blue+=b[0]-a[0]});
    close(blue,ratio);
    const g=new Graph(net,{charm:false});
    const a={path:[0,1],segs:[0]}, b={path:[1,0],segs:[0]};
    const f=g.describe([a]), r=g.describe([b]);
    assert.deepEqual(f.isNew,[...r.isNew].reverse());
    if(pattern==='11010')assert.deepEqual(f.isNew,[false,true,false,true]);
    assert.equal(f.coords.length,f.isNew.length+1);
    close(g.describe([a,b]).fresh,s.len*(1-ratio));
  });
}
