import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareStudio} from '../shared/studio-actions.js';
import {AUDIT_SKILL,TRACE_SKILL} from '../shared/studio-skills.js';
import {studyEvidence,previewTraceOption,validateStudioSkillOutput} from '../worker/studio-skill-tools.js';

test('Trace confirmation uses the underlying image position, scale and rotation',()=>{
  const project=prepareStudio({id:'trace',name:'原图',files:[]});
  const original=project.workflow.options[0];
  original.plan.underlay={fileId:'image',sourceFileId:'pdf',page:2,width:100,height:100,
    x:15,y:2,scale:.2,rotation:90,locked:true,opacity:.5,calibrationMeters:6};
  const selection={optionId:original.id,spaceIds:[]};
  const context={traceMode:'image',traceSourceId:'file-image',
    sources:[{id:'file-image',readStatus:'content'}],studioProject:project,assistantSelection:selection};
  const draft={title:'轮廓',message:'核对原图',checks:[],questions:[],sourceIds:['file-image'],
    spaces:[{name:'阅览',vertices:[[.1,.1],[.4,.1],[.4,.3],[.1,.3]]}]};
  const {trace}=validateStudioSkillOutput(draft,TRACE_SKILL,context);
  const {project:adopted,preview}=previewTraceOption(project,trace,selection,()=>crypto.randomUUID());
  assert.deepEqual(preview.option.plan.spaces[0].geometry.vertices,[[13,4],[13,10],[9,10],[9,4]]);
  assert.equal(preview.metrics.area,24);
  assert.deepEqual(preview.option.fileIds,['pdf','image']);
  assert.equal(preview.option.plan.underlay.calibrationMeters,6);
  assert.deepEqual(adopted.workflow.options[0],original);
  assert.equal(project.workflow.options.length,1);
  assert.throws(()=>validateStudioSkillOutput({...draft,sourceIds:['another-image']},TRACE_SKILL,context),/未读取/);
  assert.throws(()=>validateStudioSkillOutput({...draft,spaces:[{name:'越界',vertices:[[0,0],[.5,0],[.5,2]]}]},TRACE_SKILL,context),/坐标超出/);
});

test('Draft audit distinguishes shared edges from point contacts and verifies AI evidence references',()=>{
  const project=prepareStudio({name:'草稿'});
  const workflow=project.workflow;
  workflow.program=[{id:'room',name:'阅览',origin:'brief',area:16,count:3}];
  const option=workflow.options[0];
  option.plan.spaces=[
    {id:'a',programId:'room',x:0,y:0,width:4,depth:4,height:3},
    {id:'b',programId:'room',x:4,y:2,width:4,depth:4,height:3},
    {id:'c',programId:'room',x:8,y:6,width:4,depth:4,height:3}
  ];
  const group=studyEvidence(option,workflow,'当前方案');
  const edges=group.evidence.filter(row=>row.kind==='boundary');
  assert.equal(edges.length,1);
  assert.deepEqual(edges[0].spaceIds,['a','b']);
  assert.match(edges[0].detail,/共边 2 m/);
  const context={skillEvidence:[group],sources:[]};
  const result=evidenceIds=>validateStudioSkillOutput({message:'草稿核对',questions:[],
    observations:[{title:'共边',comment:'实物墙体待核对',sourceIds:[],evidenceIds}]},AUDIT_SKILL,context);
  assert.deepEqual(result([edges[0].id]).observations[0].evidenceIds,[edges[0].id]);
  assert.throws(()=>result(['missing-edge']),/不存在的草稿检查证据/);
});
