import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {renderHousePlan,validateHouseOutput,validateHouseSpec} from '../worker/house-plans.js';

const walls=[[[0,0],[6000,0]],[[6000,0],[6000,4000]],[[6000,4000],[0,4000]],[[0,4000],[0,0]]]
  .map(([a,b])=>({a,b,t:200,openings:[]}));
const spec={name:'样例户型',height:2800,walls,rooms:[{name:'客厅',at:[2000,1800]}]};

test('HouseSpec accepts real doors and named rooms, but rejects openings outside the wall',()=>{
  const withDoor={...spec,walls:structuredClone(walls)};
  withDoor.walls[0].openings.push({type:'door',from:300,to:1200,hinge:'from',into:[600,300]});
  assert.deepEqual(validateHouseSpec(withDoor),withDoor);
  const bad=structuredClone(withDoor);
  bad.walls[0].openings[0].to=6300;
  assert.throws(()=>validateHouseSpec(bad),/超出墙段/);
  assert.throws(()=>validateHouseSpec({...spec,walls:[...walls,walls[0]]}),/重复墙段/);
  const floor={name:'首层',height:2800,walls};
  assert.equal(validateHouseSpec({name:'两层住宅',floors:[floor,{...floor,name:'二层'}]}).floors.length,2);
});

test('HouseSpec generated from AI preserves unknown dimensions and excludes unreadable drawings',()=>{
  const context={houseSourceId:'house-drawing'};
  const request={...spec,rooms:[{...spec.rooms[0],area:null}],heightEstimated:true,scaleEstimated:true,
    notes:['层高需复核'],furniture:[]};
  const output=validateHouseOutput(request,context);
  assert.equal(output.spec.heightFrom,'estimated');
  assert.equal(output.scaleEstimated,true);
  assert.equal(output.spec.rooms[0].area,undefined);
  assert.throws(()=>validateHouseOutput({...request,walls:[]},context),/未能辨认完整户型/);
});

test('Viewer embeds only inert author data and its scripts stay isolated even in the downloaded HTML',async()=>{
  const template=(await readFile(new URL('../vendor/house-plan-designer/template.html',import.meta.url),'utf8'));
  const hostile='</script><script>window.shouldNotRun=true</script>';
  const data=validateHouseSpec({...spec,name:hostile,underlay:{image:'https://example.invalid/house.png'}});
  assert.equal(data.underlay,undefined);
  const response=renderHousePlan(template,{id:'plan',spec:data},true);
  const html=await response.text();
  assert.match(response.headers.get('content-disposition'),/^attachment/);
  const csp=response.headers.get('content-security-policy');
  const nonce=csp.match(/script-src 'nonce-([a-f0-9]+)'/)[1];
  assert.match(csp,/sandbox allow-scripts allow-downloads/);
  assert.doesNotMatch(csp,/allow-same-origin/);
  assert.match(csp,/script-src-attr 'none'/);
  assert.ok(html.includes('<meta http-equiv="Content-Security-Policy"'));
  assert.deepEqual([...html.matchAll(/<script[^>]*>/g)].map(([tag])=>tag.includes('nonce="'+nonce+'"')),[true,true,true]);
  assert.equal(html.includes(hostile),false);
  assert.equal(html.includes('example.invalid'),false);
});
