import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase,SqliteBucket} from '../server/storage.mjs';
import {api} from '../worker/api.js';
import {applyStudioActions,draftKey} from '../shared/studio-actions.js';
import {makeProject} from '../src/data.js';
import {massSection,sculptMass} from '../shared/mass-geometry.js';
import {areaOf,footprintOf} from '../shared/plan-geometry.js';
import {axonSvg,planSvg,validatePlan} from '../shared/space-planning.js';

function classroomFixture(t,extra={}){
  const db=openDatabase(':memory:'),bucket=new SqliteBucket(db);
  t.after(()=>db.close());
  const call=(user,url,body,etag)=>api(new Request('https://classroom.test'+url,{
    method:body===undefined?'GET':'POST',
    headers:{'oai-authenticated-user-id':user,'oai-authenticated-user-name':encodeURIComponent(user),
      'oai-authenticated-user-email':user+'@example.test',...(etag?{'If-Match':etag}:{})},
    body:body instanceof Uint8Array?body:body===undefined?undefined:JSON.stringify(body)
  }),{BUCKET:bucket,...extra});
  async function ok(...args){
    const response=await call(...args),value=await response.json();
    assert.ok(response.ok,JSON.stringify(value));return value;
  }
  return {bucket,call,ok};
}

test('A course accepts uploads and frozen curved drawings, assigns only one version per peer and preserves the recheck after copy',async t=>{
  const {bucket,call,ok}=classroomFixture(t);
  const classroom='/api/classrooms/architecture', task='reading-room';
  await ok('teacher','/api/classrooms',{requestId:'architecture',name:'建筑设计'});
  await ok('teacher',classroom+'/tasks',{requestId:task,name:'阅读亭',brief:'比较入口',deadline:'2020-03-02',rubric:true});
  assert.deepEqual((await ok('guest',classroom)).course.tasks,[]);
  await Promise.all(['student','peer','observer','unsubmitted'].map(user=>ok(user,classroom+'/join',{})));
  assert.equal((await ok('teacher',classroom)).course.members.length,4);
  await Promise.all(['student','peer','unsubmitted'].map(student=>ok('teacher',classroom+'/group',{student,group:'A'})));
  const document=(await ok('student','/api/final-files?name=design.pdf',new TextEncoder().encode('%PDF-1.4 sample'))).file;
  const work=await ok('student','/api/review-rooms',{kind:'final',requestId:'uploaded',title:'上传作品',files:[{id:document.id,pdfPageCount:2,pdfPages:[{page:2,text:'阅读亭入口'}]}]});
  const program=[{id:'room',name:'阅读'}];
  const rect={id:'box',programId:'room',x:5,y:5,width:12,depth:8,height:4};
  const mass=sculptMass(rect,[11,5,.15],[0,-1.25,0],.75);
  const plan=validatePlan({width:30,depth:20,spaces:[{...rect,mass}]},program);
  const versionFor=(id,level)=>({id,snapshot:{workflow:{program,options:[{id:'option',title:'体块',plan:{...plan,spaces:plan.spaces.map(s=>({...s,height:level}))}}]}}});
  await bucket.put('users/peer/state.json',JSON.stringify({projects:[{id:'project',versions:[versionFor('drawing-v1',4),versionFor('drawing-v2',5)]}]}));
  const drawing=await ok('peer','/api/review-rooms',{kind:'final',requestId:'drawing',title:'曲面作品',projectId:'project',versionId:'drawing-v1',optionId:'option'});
  assert.deepEqual(drawing.room.version.snapshot.drawing.plan.spaces[0].mass,mass);
  const version=work.room.version.id;
  const review=classroom+'/reviews/'+task+'/uploaded';
  const learner=classroom+'/reviews/'+task+'/drawing';
  assert.equal((await call('teacher',review)).status,403);
  assert.equal((await call('observer',classroom+'/submit/'+task,{room:'uploaded',version})).status,403);
  await ok('student',classroom+'/submit/'+task,{room:'uploaded',version});
  await ok('peer',classroom+'/submit/'+task,{room:'drawing',version:drawing.room.version.id});
  const teacher=(await ok('teacher',classroom)).course;
  assert.equal(teacher.tasks[0].rows.find(row=>row.id==='student').submission.versions[0].late,true);
  const frozen=await ok('teacher',learner);
  assert.equal(frozen.room.version.snapshot.drawing.plan.spaces[0].height,4);
  const drawingMark={view:'axon',x:.3,y:.4};
  const marked=await ok('teacher',learner+'/comments',{versionId:drawing.room.version.id,source:'drawing',text:'屋角高度',drawingPoint:drawingMark},frozen.etag);
  assert.deepEqual(marked.room.comments[0].drawingPoint,drawingMark);
  const currentDrawingEtag=marked.etag;
  await ok('teacher',classroom+'/allocate/'+task,{});
  assert.equal((await ok('peer',review)).room.role,'peer');
  assert.equal((await ok('unsubmitted',review)).room.role,'peer');
  assert.equal((await call('observer',review)).status,403);
  assert.equal((await call('peer','/api/review-rooms/uploaded')).status,403);
  const d=await ok('peer',review);
  const point={x:.15,y:.2,page:2,region:{width:.35,height:.25}};
  const payload={versionId:version,source:document.id,kind:'批注',text:'入口没有展开说明',imagePoint:point};
  assert.equal((await call('peer',review+'/comments',{...payload,imagePoint:{...point,region:{width:1,height:.25}}},d.etag)).status,400);
  assert.equal((await call('peer',review+'/verdict',{versionId:version,decision:'已评阅',text:'越权操作'},d.etag)).status,403);
  const report=await ok('peer',review+'/comments',payload,d.etag);
  assert.deepEqual(report.room.comments[0].imagePoint,point);
  assert.equal(report.room.comments[0].author,'同伴');
  const commentId=report.room.comments[0].id;
  const r=await ok('student','/api/review-rooms/uploaded/versions',{
    parentVersionId:version,requestId:'second',files:[{id:document.id}],note:'调整了入口'
  },report.etag);
  const latest=r.room.version.id;
  assert.equal((await ok('teacher',review+'?version=latest')).room.version.id,version);
  assert.equal((await call('teacher',review+'/versions/'+latest+'/files/'+document.id)).status,403);
  await ok('student',classroom+'/submit/'+task,{room:'uploaded',version:latest});
  assert.equal((await call('peer',review+'/versions/'+latest+'/files/'+document.id)).status,403);
  const replied=await ok('student','/api/review-rooms/uploaded/reply',{
    versionId:version,commentId,text:'已补入口说明',decision:'adopt',responseVersionId:latest,responseMaterial:{fileId:document.id,page:2}
  },r.etag);
  assert.deepEqual((await ok('peer',review)).room.comments[0].replies,[]);
  assert.equal((await ok('teacher',classroom)).course.tasks[0].rows.find(row=>row.id==='student').submission.status,'待复核');
  const verified=await ok('teacher',review+'/resolve',{versionId:version,commentId,status:'已完成'},replied.etag);
  await ok('teacher',review+'/verdict',{versionId:latest,decision:'已评阅',text:'已检查设计与改稿'},verified.etag);
  assert.equal((await ok('teacher',classroom)).course.tasks[0].rows.find(row=>row.id==='student').submission.status,'已复核');
  await ok('teacher',classroom+'/revoke/'+task,{reviewer:'peer'});
  assert.equal((await call('peer',review)).status,403);
  assert.equal((await ok('student','/api/review-rooms/uploaded?version='+version)).room.comments[0].text,payload.text);
  const revisedDrawing=await ok('peer','/api/review-rooms/drawing/versions',{
    parentVersionId:drawing.room.version.id,requestId:'drawing-second',projectId:'project',drawingVersionId:'drawing-v2',optionId:'option',note:'抬高屋面'
  },currentDrawingEtag);
  assert.equal(revisedDrawing.room.version.snapshot.drawing.plan.spaces[0].height,5);
  assert.deepEqual(revisedDrawing.room.version.snapshot.drawing.plan.spaces[0].mass,mass);
  await ok('peer',classroom+'/submit/'+task,{room:'drawing',version:revisedDrawing.room.version.id});
  assert.equal((await ok('teacher',learner)).room.version.snapshot.drawing.plan.spaces[0].height,5);
  const copy=(await ok('teacher','/api/classrooms',{requestId:'next-term',name:'明年班',copyCourseId:'architecture'})).course;
  assert.equal(copy.tasks[0].rubric,true);
  assert.deepEqual(copy.tasks[0].rows,[]);
  assert.equal(copy.tasks[0].deadline,'');
});


test('A classroom teacher can generate a grounded review only on a submitted version',async t=>{
  const fetchBefore=globalThis.fetch;
  t.after(()=>globalThis.fetch=fetchBefore);
  let calls=0;
  globalThis.fetch=async(_url,options)=>{
    calls++;
    const input=JSON.parse(JSON.parse(options.body).messages[1].content);
    const source=input.sources.find(row=>row.page===2);
    assert.equal(source.text,'入口剖面确认通行');
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({summary:'阅读亭入口依据已提供。',comments:[{
      title:'核查入口',dimension:'论据支撑',priority:0,sourceId:source.id,quote:'入口剖面',kind:'依据不足',
      evidence:'入口剖面',need:'补充净宽',suggestion:'标注尺寸',question:'高峰时能否通过？'
    }]})}}],usage:{prompt_tokens:10,completion_tokens:10}});
  };
  const {ok,call}=classroomFixture(t,{AI_PROVIDER:'deepseek',DEEPSEEK_API_KEY:'mock-teacher-key',AI_ALLOWED_EMAILS:'teacher@example.test'});
  const classApi='/api/classrooms/studio';
  await ok('teacher','/api/classrooms',{requestId:'studio',name:'设计课'});
  await ok('teacher',classApi+'/tasks',{requestId:'review',name:'阅读亭',brief:'关注入口'});
  await ok('learner',classApi+'/join',{});
  const file=(await ok('learner','/api/final-files?name=entry.pdf',new TextEncoder().encode('%PDF-1.4 sample'))).file;
  const result=await ok('learner','/api/review-rooms',{kind:'final',requestId:'pdf',title:'入口',files:[{id:file.id,pdfPageCount:2}]});
  const version=result.room.version.id;
  const request={kind:'review',projectId:'final-pdf',finalRoomId:'pdf',submissionVersionId:version,
    requestId:'teacher-ai',classroom:{id:'studio',taskId:'review'},pdfSelections:[{fileId:file.id,pages:[{page:2,text:'入口剖面确认通行'}]}]};
  assert.equal((await call('teacher','/api/ai/generate',request,result.etag)).status,403);
  await ok('learner',classApi+'/submit/review',{room:'pdf',version});
  const run=(await ok('teacher','/api/ai/generate',request,result.etag)).run;
  assert.equal(run.status,'succeeded');
  await ok('teacher','/api/ai/generate',request,result.etag);
  assert.equal(calls,1);
  const shared=(await ok('learner','/api/review-rooms/pdf')).room;
  assert.equal(shared.aiReview.comments[0].page,2);
  assert.deepEqual(shared.verdicts,[]);
});

test('Cubic shaping preserves concave ground outlines, area and fileless axon snapshots',()=>{
  const rect={id:'pavilion',programId:'room',x:4,y:4,width:12,depth:8,height:4};
  const raised={...rect,mass:sculptMass(rect,[8,9,4],[0,0,.7],.70)};
  const bulged={...raised,mass:sculptMass(raised,[11,4,.1],[0,-1.15,0],.8)};
  assert.equal(areaOf(raised),96);
  assert.ok(areaOf(bulged)>96);
  assert.equal(footprintOf(bulged).length,16);
  const program=[{id:'room',name:'阅读'}];
  const plan=validatePlan({width:34,depth:20,spaces:[bulged]},program);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)).spaces[0].mass,bulged.mass);
  assert.notEqual(axonSvg(plan,program),axonSvg({...plan,spaces:[rect]},program));
  assert.match(planSvg(plan,program),/stroke-dasharray/);
  const project=applyStudioActions(makeProject('曲面验收','',0,false),[{type:'add_space',name:'阅读室',x:5,y:5,width:12,depth:8,height:4}]).project;
  const picked=project.workflow.options[0].plan.spaces[0];
  const applied=applyStudioActions(project,[{type:'shape_mass',targetId:picked.id,expected:draftKey(picked),mass:raised.mass}]).project;
  assert.deepEqual(applied.workflow.options[0].plan.spaces[0].mass,raised.mass);
  assert.throws(()=>applyStudioActions(applied,[{type:'shape_mass',targetId:picked.id,expected:draftKey(picked),mass:null}]),/体块已被修改/);
  assert.ok(massSection(bulged,'x',.5).segments.length>1);
  const mirrored=sculptMass(rect,[6,6,4],[0,0,.4],.65,{mirror:true,locked:[52]});
  assert.equal(mirrored.controls[52][2],0);
  assert.equal(mirrored.controls[53][2],mirrored.controls[54][2]);
  const lShape={id:'L',programId:'room',geometry:{kind:'polygon',vertices:[[3,3],[16,3],[16,7],[9,7],[9,12],[3,12]]},height:4};
  assert.equal(areaOf(lShape),82);
  const roof=sculptMass(lShape,[7,5,4],[0,0,.6],.7);
  const fitted=validatePlan({...plan,spaces:[{...lShape,mass:roof}]},program);
  assert.equal(areaOf(fitted.spaces[0]),82);
  assert.doesNotMatch(axonSvg(fitted,program),/NaN/);
  assert.throws(()=>sculptMass(rect,[8,9,4],[0,0,-20],.55),/体块|幅度/);
});
