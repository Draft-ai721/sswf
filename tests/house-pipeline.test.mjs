import test from 'node:test';
import assert from 'node:assert/strict';
import {FLASH_DRAWING,drawingCrop,matchesDrawingRun,validateFlashDrawing,validateProDrawing} from '../worker/house-pipeline.js';

const canvas={width:1200,height:800};
const coords=[[[100,100],[400,100]],[[400,100],[800,100]],[[800,100],[800,800]],
  [[100,800],[800,800]],[[100,100],[100,800]]];
const flash=()=>validateFlashDrawing({
  walls:coords.map(([a,b],index)=>({a,b,t:index===2?null:12,openings:index===2?
    [{type:'window',start:.3,end:.55}]:[]})),
  labels:[{kind:'room',text:'阅览室',at:[300,320]},{kind:'dimension',text:'6000',at:[440,40]}],
  notes:'核对玻璃尺寸'
},{drawingSize:canvas});

test('Flash coordinates match the source aspect ratio and Pro merges only supported wall groups',()=>{
  const evidence=flash();
  assert.deepEqual(evidence.walls[0].a,[120,80]);
  assert.deepEqual(evidence.walls[1].b,[960,80]);
  const model=validateProDrawing({wallGroups:[[0,1],[2,3],[4]],roomLabelIndexes:[0],notes:[]},{drawingEvidence:evidence});
  assert.equal(model.walls.length,4,'merge collinear runs but keep perpendicular segments separate');
  assert.deepEqual(model.walls[0].b,[960,80]);
  assert.deepEqual(model.walls[1].openings,evidence.walls[2].openings);
  assert.equal(model.labels.length,2);
  assert.deepEqual(model.notes,['核对玻璃尺寸']);
});

test('Pro cannot invent a wall, reuse the same wall in two groups or name a room from a dimension',()=>{
  const context={drawingEvidence:flash()};
  for(const groups of [[[0,99],[2],[3]],[[0,1],[1],[2],[3]]]){
    assert.throws(()=>validateProDrawing({wallGroups:groups,roomLabelIndexes:[],notes:[]},context),/不存在或重复/);
  }
  assert.throws(()=>validateProDrawing({wallGroups:[[0,1],[2],[3],[4]],roomLabelIndexes:[1]},context),/无效的房间标注/);
});

test('A successful Flash result is scoped to its original drawing, page, crop and review version',()=>{
  const crop=drawingCrop({x:20,y:100,width:450,height:800});
  const source={provider:FLASH_DRAWING,fileId:'sheet',page:2,crop};
  const run={kind:'house-plan',status:'succeeded',finalRoomId:'room',submissionVersionId:'v1',houseSource:source,output:flash()};
  assert.ok(matchesDrawingRun(run,'room','v1',source,FLASH_DRAWING));
  assert.ok(!matchesDrawingRun(run,'room','v2',source,FLASH_DRAWING));
  assert.ok(!matchesDrawingRun(run,'room','v1',{...source,page:1},FLASH_DRAWING));
  assert.ok(!matchesDrawingRun(run,'different','v1',source,FLASH_DRAWING));
  assert.ok(!matchesDrawingRun(run,'room','v1',{...source,crop:{...crop,x:500}},FLASH_DRAWING));
  assert.ok(!matchesDrawingRun(run,'room','v1',{...source,crop:undefined},FLASH_DRAWING));
  assert.throws(()=>drawingCrop({x:500,y:0,width:501,height:500}),/框选范围无效/);
  assert.throws(()=>drawingCrop({x:0,y:0,width:8,height:500}),/框选范围无效/);
});
