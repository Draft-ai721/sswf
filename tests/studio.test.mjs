import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {makeProject,createSeed} from '../src/data.js';
import {prepareStudio,studioOption,applyStudioActions,captureDraft,DraftHistory,localStudioIntent} from '../shared/studio-actions.js';
import {planMetrics} from '../shared/space-planning.js';
import {validateOutput} from '../worker/ai-contract.js';
import {createStudioServer} from '../server/index.mjs';
const blank=()=>prepareStudio(makeProject('未命名项目','',0,false));
const add=p=>applyStudioActions(p,[{type:'add_space',name:'交流区',area:20}]);
test('Blank project starts without brief, program or required descriptive fields',()=>{const p=blank();assert.equal(p.workflow.program.length,0);assert.equal(studioOption(p).plan.spaces.length,0);assert.equal(p.description,'');const result=add(p);assert.equal(p.workflow.program.length,0);assert.equal(result.project.workflow.program[0].origin,'sketch');assert.equal(planMetrics(studioOption(result.project).plan).area,20)});
test('Instance edits leave the formal requirement and sibling spaces unchanged',()=>{let p=add(blank()).project;const s=studioOption(p).plan.spaces[0];p.workflow.program[0].origin='brief';p=applyStudioActions(p,[{type:'duplicate_space',targetId:s.id}]).project;const next=applyStudioActions(p,[{type:'update_space',targetId:s.id,name:'安静交流',area:25}]).project;assert.equal(next.workflow.program[0].area,20);assert.equal(next.workflow.program[0].name,'交流区');assert.equal(studioOption(next).plan.spaces[1].width*studioOption(next).plan.spaces[1].depth,20);assert.equal(studioOption(next).plan.spaces[0].label,'安静交流')});
test('Invalid targets, arbitrary code, excess actions and bounds fail atomically',()=>{const p=add(blank()).project,before=JSON.stringify(p);for(const actions of [[{type:'delete_space',targetId:'foreign-id'}],[{type:'eval',notes:'alert(1)'}],[{type:'update_space',targetId:studioOption(p).plan.spaces[0].id,x:29}],Array(11).fill({type:'add_space',name:'x',area:10}),[{type:'add_space',name:'ok',area:10},{type:'add_space',area:-1}]])assert.throws(()=>applyStudioActions(p,actions));assert.equal(JSON.stringify(p),before)});
test('Copy creates independent geometry and does not choose a preferred design for student',()=>{const p=add(blank()).project,next=applyStudioActions(p,[{type:'duplicate_option'}]);assert.equal(next.project.workflow.options.length,2);assert.notEqual(studioOption(next.project,next.optionId).plan.spaces[0].id,studioOption(p).plan.spaces[0].id);assert.equal(next.project.workflow.selectedOptionId,p.workflow.selectedOptionId)});
test('Local chat interprets explicit edits and asks for selection without model calls',()=>{const p=add(blank()).project,s=studioOption(p).plan.spaces[0],selection={optionId:studioOption(p).id,spaceIds:[s.id]};assert.equal(localStudioIntent('加一个20㎡交流区',p).actions[0].area,20);assert.equal(localStudioIntent('把选中的空间放大10%',p,selection).actions[0].scale,1.1);assert.equal(localStudioIntent('改成25平方米',p,selection).actions[0].area,25);assert.ok(localStudioIntent('删除',p).clarify);assert.equal(localStudioIntent('检查面积',p).command,'metrics');assert.equal(localStudioIntent('不要改为25㎡',p,selection),null);assert.equal(localStudioIntent('为什么要放大10%？',p,selection),null)});
test('Undo and redo restore draft while preserving newer discussion, model records and files',()=>{const p=blank(),next=add(p).project,h=new DraftHistory();h.record(captureDraft(p),captureDraft(next),'新增空间');next.workflow.assistantLog=[{id:'chat',text:'后来的消息'}];next.workflow.aiCandidates=[{id:'candidate'}];next.aiRunIds=['run-1'];next.feedback.push({id:'teacher-feedback'});next.files.push({id:'material'});const undone=h.step(next).project;assert.deepEqual(captureDraft(undone),captureDraft(p));assert.deepEqual(undone.aiRunIds,['run-1']);assert.equal(undone.feedback.at(-1).id,'teacher-feedback');assert.equal(undone.workflow.assistantLog[0].id,'chat');assert.equal(undone.workflow.aiCandidates[0].id,'candidate');assert.equal(undone.files.at(-1).id,'material');assert.deepEqual(captureDraft(h.step(undone,true).project),captureDraft(next))});
test('Undo refuses to overwrite changes from another editing entry point',()=>{const p=blank(),next=add(p).project,h=new DraftHistory();h.record(captureDraft(p),captureDraft(next));next.name='从别处修改';assert.throws(()=>h.step(next),/其他入口/);assert.equal(next.name,'从别处修改');assert.equal(h.undoStack.length,0)});
test('AI action validation rejects foreign space IDs and invalid geometry before apply',()=>{const p=add(blank()).project,context={studioProject:p,assistantSelection:{optionId:studioOption(p).id,spaceIds:[]}},output=actions=>({message:'建议',actions,questions:[]});assert.throws(()=>validateOutput(output([{type:'update_space',targetId:'foreign',area:20}]),'assistant',[],context));assert.throws(()=>validateOutput(output([{type:'add_space',name:'错误',width:NaN}]),'assistant',[],context));assert.deepEqual(validateOutput(output([]),'assistant',[],context).actions,[])});
test('Authenticated assistant applies once, preserves history and refuses stale or foreign context',async()=>{const dir=await mkdtemp(resolve(tmpdir(),'studio-actions-')),origin='https://studio.test',token='test-bootstrap-'.repeat(4),original=globalThis.fetch;let app,cookie='',calls=0,mode='ok',context;const call=(path,method='GET',body,headers={})=>app.handle(new Request(origin+path,{method,headers:{Origin:origin,cookie,...headers},body:body===undefined?undefined:JSON.stringify(body)}));const good=async(...args)=>{const r=await call(...args),d=await r.json();assert.ok(r.ok,JSON.stringify(d));return d};try{app=await createStudioServer({dataDir:dir,origin,bootstrapToken:token,publicDir:'dist/public'});const setup=await call('/api/auth/setup','POST',{token,email:'studio@example.test',name:'学生',password:'owner-password-123'});cookie=setup.headers.get('set-cookie').split(';')[0];globalThis.fetch=async(url,options)=>{if(url.endsWith('/models'))return Response.json({data:[{id:'deepseek-chat'}]});calls++;context=JSON.parse(JSON.parse(options.body).messages[1].content);if(mode==='failure')return Response.json({error:{message:'private'}},{status:429});return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({message:'已提出交流空间，可继续调整。',actions:mode==='clarify'?[]:[{type:'add_space',name:'交流区',area:20}],questions:mode==='clarify'?['想优先照顾哪些使用者？']:[]})}}],usage:{prompt_tokens:10,completion_tokens:20}})};await good('/api/admin/ai','POST',{apiKey:'test-studio-key-1234567890',enabled:true,userDailyLimit:20,siteDailyLimit:30});let state=createSeed();state.projects=[blank()];let p=state.projects[0],tag=(await good('/api/state','PUT',state,{'If-None-Match':'*'})).etag;const selection={optionId:studioOption(p).id,spaceIds:[]},input=id=>({projectId:p.id,requestId:id,kind:'assistant',assistantInput:'帮我探索一个交流空间的布局',assistantSelection:selection,assistantMessages:[],fileIds:[],views:[]});assert.equal((await call('/api/ai/generate','POST',{...input('foreign'),assistantSelection:{optionId:'foreign',spaceIds:[]}},{'If-Match':tag})).status,400);assert.equal(calls,0);const run=(await good('/api/ai/generate','POST',input('action-run'),{'If-Match':tag})).run;assert.equal(run.status,'succeeded');assert.equal(context.assistantFacts.optionId,selection.optionId);assert.equal(context.studioProject,undefined,'server validation state is not sent to the provider');assert.equal(calls,1);await good('/api/ai/generate','POST',input('action-run'),{'If-Match':tag});assert.equal(calls,1);state.projects[0].workflow.assistantLog=[{id:'log-1',role:'user',text:'稍后追加聊天',source:'local',runId:'',optionId:selection.optionId,createdAt:new Date().toISOString()}];tag=(await good('/api/state','PUT',state,{'If-Match':tag})).etag;const preview=(run,mode='current')=>good('/api/ai/runs/'+run+'/preview','POST',{optionId:selection.optionId,mode},{'If-Match':tag});
const actionPreview=await preview('action-run');
assert.deepEqual(await preview('action-run'),actionPreview);
const copyPreview=await preview('action-run','copy');
assert.notEqual(actionPreview.preview.optionId,copyPreview.preview.optionId);
assert.equal((await good('/api/state')).etag,tag);
assert.equal((await call('/api/ai/runs/action-run/apply','POST',{}, {'If-Match':tag})).status,400);
const savedTag=tag;
const applied=await good('/api/ai/runs/action-run/apply','POST',{proposalId:actionPreview.proposalId},{'If-Match':tag});
assert.deepEqual(applied.assistantResult.createdIds,actionPreview.preview.createdIds);
assert.equal((await call('/api/ai/runs/action-run/apply','POST',{proposalId:copyPreview.proposalId},{'If-Match':savedTag})).status,409);
state=applied.state;tag=applied.etag;assert.equal(state.projects[0].workflow.options[0].plan.spaces.length,1);assert.equal(applied.assistantResult.createdIds.length,1);assert.equal((await good('/api/ai/runs/action-run/apply','POST',{proposalId:actionPreview.proposalId},{'If-Match':savedTag})).alreadyApplied,true);assert.equal(state.projects[0].workflow.assistantLog.length,1);await good('/api/ai/generate','POST',input('stale-run'),{'If-Match':tag});const stalePreview=await preview('stale-run');
state.projects[0].name='手动改名';tag=(await good('/api/state','PUT',state,{'If-Match':tag})).etag;
const stale=await call('/api/ai/runs/stale-run/apply','POST',{proposalId:stalePreview.proposalId},{'If-Match':tag});assert.equal(stale.status,409);assert.equal((await stale.json()).code,'source_changed');mode='clarify';assert.equal((await good('/api/ai/generate','POST',input('clarify-run'),{'If-Match':tag})).run.output.actions.length,0);mode='failure';const failure=await call('/api/ai/generate','POST',input('failed-run'),{'If-Match':tag});assert.ok(!failure.ok);assert.equal(calls,4);assert.equal((await good('/api/state')).state.projects[0].name,'手动改名');assert.equal((await call('/api/ai/runs/action-run','GET',undefined,{cookie:''})).status,401)}finally{globalThis.fetch=original;if(app)await app.close();await rm(dir,{recursive:true,force:true})}});

test('Concept skill rejects guesses cited as documents and invalid or duplicate geometry',()=>{
  const project=blank();
  const selection={optionId:studioOption(project).id,spaceIds:[]};
  const sources=[
    {id:'request',text:'比较庭院和步道'},
    {id:'unread-pdf',readStatus:'list-only'}
  ];
  const draft=(x,width=5)=>({
    title:'阅览区 '+x,strategy:'留出活动场地',circulation:'经南侧入口到达阅览区',
    sourceIds:['request'],assumptions:['入口方向待核实'],checks:[],
    spaces:[{name:'阅览区',programId:'',x,y:1,width,depth:4,height:3}]
  });
  const verify=alternatives=>validateOutput({message:'两套草稿',alternatives,questions:[]},
    'concept',sources,{studioProject:project,assistantSelection:selection});
  assert.equal(verify([draft(1),draft(7,6)]).alternatives.length,2);
  assert.throws(()=>verify([draft(1),draft(7)]),/相同的空间布局/);
  assert.throws(()=>verify([draft(1),draft(29)]),/画布检查/);
  assert.throws(()=>verify([draft(1),{...draft(7),sourceIds:['unread-pdf']}]),/未读取的材料/);
  const overlapping=draft(7);
  overlapping.spaces.push({...overlapping.spaces[0],x:8});
  assert.throws(()=>verify([draft(1),overlapping]),/重叠空间/);
  assert.equal(project.workflow.options.length,1);
  assert.equal(project.workflow.program.length,0);
});
