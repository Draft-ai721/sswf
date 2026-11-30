import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase,SqliteBucket} from '../server/storage.mjs';
import {rebuildReviewDirectory} from '../server/review-directory.mjs';
import {api} from '../worker/api.js';
import {parseReviewPages} from '../src/review-ai-selection.js';
import {retainStudioHistory} from '../src/studio-history.js';
import {openskpFixes} from '../scripts/openskp-plugin.mjs';

function fixture(t,options={}){
 const db=openDatabase(':memory:'),bucket=new SqliteBucket(db);
 t.after(()=>db.close());
 const apiCall=(user,path,method='GET',body,etag,confirmed=true)=>api(new Request('https://studio.test'+path,{
    method,headers:{'oai-authenticated-user-id':user,'oai-authenticated-user-name':encodeURIComponent('身份 '+user),
      ...(confirmed?{'oai-authenticated-user-email':user+'@example.test'}:{}),...(etag?{'If-Match':etag}:{})},
    body:body instanceof Uint8Array?body:body===undefined?undefined:JSON.stringify(body)
 }),{BUCKET:bucket,...options});
 const good=async(...args)=>{
   const response=await apiCall(...args),data=await response.json();
   assert.ok(response.ok,JSON.stringify(data));return data;
 };
 const submit=async(requestId,data={},files=null)=>{
   const original=(await good('student','/api/final-files?name=board.pdf','POST',new TextEncoder().encode('%PDF-1.4 sample'))).file;
   const materials=files||[{id:original.id,pdfPageCount:15,pdfPages:[{page:1,text:'原材料第一页'}]}];
   return good('student','/api/review-rooms','POST',{kind:'final',requestId,title:'阅览亭 '+requestId,files:materials,...data});
 };
 return {db,bucket,apiCall,good,submit};
}

test('A backfilled SQLite directory keeps 120 rooms, stable cursors, owner trash and search isolation',async t=>{
 const {db,apiCall,good,submit}=fixture(t);
 for(let i=0;i<120;i++)await submit('room-'+String(i).padStart(3,'0'));
 await good('student','/api/review-rooms/room-000/trash','POST',{trashed:true},
   (await good('student','/api/review-rooms/room-000')).etag);
 // Simulate migration from a truncated legacy directory with no projection.
 db.prepare('DELETE FROM review_directory').run();
 db.prepare('DELETE FROM objects WHERE key=?').run('users/student/review-rooms.json');
 rebuildReviewDirectory(db);
 const list='/api/review-rooms?kind=final&view=mine';
 const ids=[];
 for(let cursor=null,first=true;first||cursor;first=false){
   const result=await good('student',list+(cursor?'&cursor='+encodeURIComponent(cursor):''));
   assert.ok(result.rooms.length<=30);
   ids.push(...result.rooms.map(r=>r.id));cursor=result.nextCursor;
 }
 assert.equal(ids.length,119);
 assert.equal(new Set(ids).size,119);
 assert.deepEqual((await good('student','/api/review-rooms?kind=final&view=trash')).rooms.map(row=>row.id),['room-000']);
 assert.deepEqual((await good('student',list+'&q=room-005')).rooms.map(row=>row.id),['room-005']);
 assert.deepEqual((await good('stranger',list+'&q=room-005')).rooms,[]);
 assert.equal((await apiCall('stranger','/api/review-rooms/room-000')).status,403);
});

test('Template invite, attached V2 page and original teacher verification preserve version permissions and rubric',async t=>{
 const {apiCall,good,submit}=fixture(t);
 const template={requestId:'architecture-task',name:'校园任务',brief:'设计阅览亭',materials:'展板和模型',deadline:'2027-01-18',rubric:true};
 assert.equal((await apiCall('teacher','/api/course-templates','POST',template,null,false)).status,403);
 const published=(await good('teacher','/api/course-templates','POST',template)).template;
 assert.equal(published.owner,undefined);
 const created=await submit('course-work',{courseTemplateId:published.id});
 const path='/api/review-rooms/'+created.room.id, originalId=created.room.version.id;
 const invitations=(await good('teacher','/api/review-rooms/invitations')).invitations;
 assert.equal(invitations.length,1);
 assert.deepEqual(Object.keys(invitations[0]).sort(),['expiresAt','inviteId','inviter','roomId']);
 assert.deepEqual((await good('stranger','/api/review-rooms/invitations')).invitations,[]);
 assert.equal((await apiCall('teacher',path)).status,403);
 const acceptance={inviteId:invitations[0].inviteId};
 assert.equal((await apiCall('stranger',path+'/accept-invitation','POST',acceptance)).status,403);
 await good('teacher',path+'/accept-invitation','POST',acceptance);
 await good('teacher',path+'/accept-invitation','POST',acceptance);
 assert.deepEqual((await good('teacher','/api/review-rooms/invitations')).invitations,[]);
 const first=(await good('teacher',path)).room.version.snapshot.files[0];
 let room=await good('teacher',path);
 const issue=await good('teacher',path+'/comments','POST',{source:first.id,text:'请标明入口。',imagePoint:{x:.2,y:.3,page:1}},room.etag);
 const commentId=issue.room.comments[0].id;
 room=await good('student',path);
 const revise=await good('student',path+'/versions','POST',{requestId:'revision-two',parentVersionId:originalId,files:[{id:first.id}],note:'补图'},room.etag);
 const changed=revise.room.latestVersionId,reply={versionId:originalId,commentId,text:'已经在第二页标注。',decision:'adopt',
   responseVersionId:changed,responseMaterial:{fileId:first.id,page:2}};
 const replied=await good('student',path+'/reply','POST',reply,revise.etag);
 assert.equal(replied.room.comments[0].replies[0].responseVersionId,changed);
 assert.equal(replied.room.comments[0].replies[0].responseMaterial.page,2);
 const task=(await good('teacher','/api/review-rooms?kind=final&view=received')).rooms[0].reviewTask;
 assert.deepEqual(task,{status:'recheck',versionId:originalId,commentId});
 assert.equal((await apiCall('stranger',path+'/versions/'+changed+'/files/'+first.id)).status,403);
 const verified=await good('teacher',path+'/resolve','POST',{commentId,versionId:originalId,status:'已完成'},replied.etag);
 assert.equal(verified.room.comments[0].status,'已完成');
 const verdict=await good('teacher',path+'/verdict','POST',{versionId:changed,decision:'已评阅',text:'可复核。',
   rubric:[{id:'site',note:'证据齐全',score:4},{id:'circulation',note:'入口明确',score:null},{id:'evidence',note:'',score:null}]},verified.etag);
 assert.equal(verdict.room.verdicts[0].rubric.version,'architecture-v1');
 assert.equal(verdict.room.verdicts[0].rubric.criteria[0].score,4);
 assert.equal((await good('teacher','/api/review-rooms?kind=final&view=received')).rooms[0].reviewTask.status,'done');
});

test('Selected PDF pages beyond ten are anchored to the submitted version and duplicate requests are billed once',async t=>{
 const originalFetch=globalThis.fetch;
 t.after(()=>globalThis.fetch=originalFetch);
 const {apiCall,good,submit}=fixture(t,{AI_PROVIDER:'deepseek',DEEPSEEK_API_KEY:'test-final-key',AI_ALLOWED_EMAILS:'student@example.test'});
 let calls=0;
 globalThis.fetch=async(url,options)=>{
   calls++;
   const context=JSON.parse(JSON.parse(options.body).messages[1].content);
   const source=context.sources.find(row=>row.page===12);
   assert.equal(source.text,'第十二页是入口剖面');
   assert.ok(!context.sources.some(row=>row.page===1));
   return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({summary:'入口剖面已提供。',comments:[{
     title:'核对入口',dimension:'论据支撑',priority:0,sourceId:source.id,quote:'入口剖面',kind:'依据不足',
     evidence:'有入口剖面',need:'补充材料做法',suggestion:'注明入口材料',question:'剖面如何说明无障碍？'
   }]})}}],usage:{prompt_tokens:10,completion_tokens:10}});
 };
 const room=await submit('pdf-work');
 const fileId=room.room.version.snapshot.files[0].id;
 const data={kind:'review',projectId:'final-pdf-work',finalRoomId:'pdf-work',requestId:'evidence-run',
   pdfSelections:[{fileId,pages:[{page:12,text:'第十二页是入口剖面'}]}]};
 assert.equal((await apiCall('student','/api/ai/generate','POST',{...data,pdfSelections:[{fileId,pages:[{page:16,text:'无此页'}]}]},room.etag)).status,400);
 const run=(await good('student','/api/ai/generate','POST',data,room.etag)).run;
 assert.equal(run.status,'succeeded',JSON.stringify(run));
 await good('student','/api/ai/generate','POST',data,room.etag);
 assert.equal(calls,1);
 const evidence=(await good('student','/api/review-rooms/pdf-work')).room.aiReview;
 assert.deepEqual(evidence.coverage[0].selectedPages,[12]);
 assert.equal(evidence.comments[0].page,12);
});

test('Page range input and bookmarked design requests are bounded',()=>{
 assert.deepEqual(parseReviewPages('15-17， 1, 17'),[1,15,16,17]);
 assert.throws(()=>parseReviewPages('1-11'));
 const first={role:'user',text:'要求'},favorite={role:'user',text:'要保留',favorite:true};
 const long=[first,favorite,...Array.from({length:160},(_,i)=>({role:'user',text:String(i)}))];
 const saved=retainStudioHistory(long);
 assert.equal(saved.length,80);
 assert.deepEqual(saved.slice(0,2),[first,favorite]);
});

test('OpenSKP patch matches its exact dependency entry on both path styles',()=>{
 let filter;
 openskpFixes.setup({onLoad(options){filter=options.filter}});
 assert.ok(filter.test('/workspace/node_modules/openskp/dist/index.mjs'));
 assert.ok(filter.test('C:\\studio\\node_modules\\openskp\\dist\\index.mjs'));
 assert.equal(filter.test('/workspace/node_modules/openskp/dist/another.mjs'),false);
});
