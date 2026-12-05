import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {HOUSE_KIND,renderHousePlan,validateHouseFurnitureOutput,validateHouseOutput,validateHouseSpec} from '../worker/house-plans.js';
import {drawingToHouseSpec} from '../src/house-drawing-geometry.js';
import {callProvider} from '../worker/ai-provider.js';

const walls=[[[0,0],[6000,0]],[[6000,0],[6000,4000]],[[6000,4000],[0,4000]],[[0,4000],[0,0]]]
  .map(([a,b])=>({a,b,t:200,openings:[]}));
const spec={name:'样例户型',height:2800,walls,rooms:[{name:'客厅',at:[2000,1800]}]};

test('Furniture candidates use the cropped canvas and only confirmed furniture shares the measured scale',()=>{
  const row={key:'sofa',at:[250,500],size:[300,100],rot:-90};
  const out=validateHouseFurnitureOutput({furniture:[row,{...row,at:[252,500]},
    {...row,key:'unknown'},{...row,at:[1001,0]},{...row,size:[0,100]},{...row,rot:500},
    {key:'bed18',at:[500,500],size:[200,300],rot:0}],notes:['核对沙发方向。']},{
    furnitureDrawingSize:{width:800,height:500}
  });
  assert.deepEqual(out,{width:800,height:500,furniture:[
    {key:'sofa',at:[200,250],size:[240,80],rot:270},
    {key:'bed18',at:[400,250],size:[160,240],rot:0}
  ],notes:['核对沙发方向。']});
  const pixelWalls=walls.map(wall=>({...wall,a:wall.a.map(n=>n/10),b:wall.b.map(n=>n/10),t:wall.t/10}));
  const draft=drawingToHouseSpec({name:'样例户型',walls:pixelWalls,scale:10,furniture:[out.furniture[0]]});
  assert.deepEqual(draft.walls,walls);
  assert.deepEqual(validateHouseSpec(draft).furniture,[{key:'sofa',at:[2000,2500],w:2400,d:800,rot:270}]);
});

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
  assert.throws(()=>validateHouseOutput({...request,walls:[],notes:['选中的是项目封面']},context),
    /未能提取至少三段墙体.*选中的是项目封面/);
});

test('Valid recognized walls still open when the model omits or varies review notes',()=>{
  const context={houseSourceId:'house-drawing'};
  const result={...spec,scaleEstimated:false,heightEstimated:false,furniture:[]};
  const overlong='隔'.repeat(300);
  const cases=[
    [undefined,[]],
    ['  隔墙厚度需要复核。  ',['隔墙厚度需要复核。']],
    [[null,' ',{text:'核对北侧门窗。'},overlong],['核对北侧门窗。',overlong.slice(0,240)]],
    [Array.from({length:10},(_,i)=>'待核对 '+i),Array.from({length:8},(_,i)=>'待核对 '+i)]
  ];
  for(const [notes,expected] of cases){
    const output=validateHouseOutput({...result,notes},context);
    assert.deepEqual(output.spec.walls,walls);
    assert.deepEqual(output.notes,expected);
    assert.deepEqual(output.spec.comments.map(note=>note.text),expected);
  }
  assert.throws(()=>validateHouseOutput({...result,walls:[]},context),/未能提取至少三段墙体/);
  const badWalls=structuredClone(walls);
  badWalls[0].t=0;
  assert.throws(()=>validateHouseOutput({...result,walls:badWalls},context),/墙中线坐标或墙厚无效/);
});

test('DeepSeek receives the full-resolution floor plan from the review module',async t=>{
  const image='data:image/png;base64,iVBORw0KGgo=';
  t.mock.method(globalThis,'fetch',async (endpoint,options)=>{
    assert.equal(endpoint,'https://api.deepseek.com/chat/completions');
    const {messages}=JSON.parse(options.body);
    assert.deepEqual(messages[1].content.filter(part=>part.type==='image_url'),[
      {type:'image_url',image_url:{url:image,detail:'high'}}
    ]);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
      ...spec,heightEstimated:true,scaleEstimated:true,furniture:[]
    })}}]});
  });
  const {output}=await callProvider({provider:'deepseek',model:'deepseek-test-vision',key:'mock'},
    HOUSE_KIND,{houseSourceId:'house-drawing',sources:[{id:'house-drawing'}]},
    [{type:'input_image',image_url:image,detail:'high'}],response=>response.arrayBuffer());
  assert.deepEqual(output.spec.walls,walls);
  assert.deepEqual(output.notes,[]);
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
