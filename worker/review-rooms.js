import {RoomError,valid,versionSummaries,sharedRevision,addRevision,conceptAnchor,conceptTasks,taskSummary,markTasksRead} from './concept-revisions.js';
import {houseSource,houseDraft,houseSummary,importHouseSpec,publishedHouse,publishHouse,renderHousePlan} from './house-plans.js';
import {modelSnapshot} from './models.js';
import {findMentor} from './mentors.js';
import {classroomGrant} from './classrooms.js';
import {courseTemplate} from './course-templates.js';
import {makeReviewRubric} from '../shared/review-rubric.js';
import {createFinalSubmission,addFinalVersion,finalAiState,finalLatest,finalVersion,finalEntryVersion,finalVerdicts,finalVerdictHistory,reviewImageBytes,publishedReviewRuns,publishedReviewRun} from './final-submissions.js';
const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
const required=(s,max)=>{if(typeof s!=='string'||!s.trim()||s.length>max)throw new RoomError('请填写有效内容，且不要超过长度限制。');return s.trim()};
async function read(b,k){const r=await b.get(k);return r?{value:await r.json(),etag:r.etag}:null}
const roomKey=id=>'review-rooms/'+id+'.json';
async function write(b,k,old,value){const r=await b.put(k,JSON.stringify(value),{onlyIf:old?{etagMatches:old.etag}:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/json'}});if(!r)throw new RoomError('讨论已在其他页面更新，请刷新后重试。',409);return r}
async function digest(s){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('')}
async function index(b,prefix,id){const k=prefix+'review-rooms.json';for(let i=0;i<5;i++){const old=await read(b,k);try{await write(b,k,old,[id,...(old?.value||[]).filter(x=>x!==id)]);return}catch(e){if(e.status!==409)throw e}}throw new RoomError('暂时无法登记评审室，请重试。',503)}
function access(room,user){if(room.owner===user)return 'owner';if(room.trashedAt)throw new RoomError('作者已将作品移到回收站。',403);const member=room.members.find(m=>m.user===user);const invite=member&&room.invites.find(i=>i.id===member.inviteId);if(!invite||invite.revoked||Date.parse(invite.expiresAt)<=Date.now())throw new RoomError('未获得评审授权，或邀请已过期、已撤销。',403);return invite.role}
function present(room,role,user){return {...room,operations:undefined,modelResults:undefined,versionModels:undefined,
 comments:room.comments.map(({authorId,...comment})=>({...comment,canResolve:role==='reviewer'&&(!authorId||authorId===user)})),
 ...(room.kind!=='final'?{versions:versionSummaries(room),tasks:conceptTasks(room,role,user)}:{}),
 owner:undefined,ownerPrefix:undefined,members:undefined,invites:role==='owner'?room.invites.map(({tokenHash,targetUser,...i})=>({...i,acceptedCount:room.members.filter(m=>m.inviteId===i.id).length})):undefined,role}}
async function viewFor(b,prefix,room,role,user,versionId,grant){
 const view=present(room,role,user);
 if(room.kind!=='final')view.taskSummary=await taskSummary(b,prefix,room,role,user);
 else{
   const version=await finalVersion(b,room,versionId);
   const verdicts=finalVerdicts(room,version.id);
   Object.assign(view,{version,housePlan:houseSummary(await publishedHouse(b,room,version)),verdicts,verdict:verdicts.at(-1),latestVersionId:finalLatest(room),
     verdictHistory:finalVerdictHistory(room,version.id).map(({authorId,...row})=>row),
     versions:versionSummaries(room),revisionSelected:version.id!==room.version.id,
     comments:view.comments.filter(c=>finalEntryVersion(room,c)===version.id)});
   if(grant){
     view.course=grant.course;
     view.classroom={id:grant.courseId,taskId:grant.taskId};
     view.sharedVersions=undefined;
     view.latestVersionId=grant.latest;
     view.versions=view.versions.filter(row=>grant.versions.includes(row.id));
     view.comments=view.comments.map(comment=>({...comment,canResolve:role==='reviewer',replies:role==='peer'?[]:comment.replies.map(reply=>grant.versions.includes(reply.responseVersionId)||!reply.responseVersionId?reply:{...reply,responseVersionId:undefined,responseMaterial:undefined})}));
   }
 }
 return view;
}
function finalFile(room,version,id){
 const files=version.snapshot.files;
 return files.find(file=>file.id===id)||(files.some(file=>file.previewId===id)?{id,type:'jpg'}:null)||
   room.comments.filter(c=>finalEntryVersion(room,c)===version.id).flatMap(c=>c.replies.flatMap(r=>r.files||[])).find(file=>file.id===id);
}
const evidenceKey=(room,versionId,id)=>'review-rooms/'+room.id+'/evidence/'+versionId+'/'+id;
const evidenceImage=(body,type)=>new Response(body,{headers:{'Content-Type':type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"}});
async function finalEvidence(b,room,version,kind,id,viewId){
 if(kind==='evidence'&&room.comments.some(c=>finalEntryVersion(room,c)===version.id&&c.point?.imageId===id)){
   const object=await b.get(evidenceKey(room,version.id,id));
   if(object)return evidenceImage(object.body,object.httpMetadata.contentType);
 }
 if(kind==='ai-views'){
   for(const entry of await publishedReviewRuns(b,room,version.id)){
     if(entry.id!==id)continue;
     const run=await publishedReviewRun(b,room,version.id,entry);
     const view=run?.views?.find(row=>row.id===viewId);
     if(view){const image=reviewImageBytes(view.dataUrl);return evidenceImage(image.bytes,image.type)}
   }
 }
 throw new RoomError('证据不属于此评审版本。',404);
}
async function roomFile(b,room,f,kind){if(!f)throw new RoomError('材料不属于共享版本。',404);const isModel=kind==='models';const conversion=f.conversion;if(isModel&&(!conversion?.resultId||conversion.status!=='ready'))throw new RoomError('此快照没有可用的模型转换结果。',404);if(room.kind!=='final'){
 const original=await b.head(room.ownerPrefix+'files/'+f.id);
 if(original?.customMetadata?.project!==room.projectId)throw new RoomError('材料不属于共享项目。',404);
}const key=room.ownerPrefix+(isModel?'models/'+f.id+'/results/'+conversion.resultId+'.glb':'files/'+f.id);const obj=await b.get(key);if(!obj)throw new RoomError('材料不可用。',404);return new Response(obj.body,{headers:{'Content-Type':isModel?'model/gltf-binary':obj.httpMetadata?.contentType||'application/octet-stream','Cache-Control':'private, no-store','Content-Disposition':(f.type==='skp'&&!isModel?'attachment':'inline')+'; filename="material.'+(isModel?'glb':f.type)+'"','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'; style-src 'unsafe-inline'"}})}
export async function reviewRoomsApi(request,env,prefix,{readJson}){const u=new URL(request.url);
 const scoped=u.pathname.match(/^\/api\/classrooms\/([a-zA-Z0-9-]{1,80})\/reviews\/([a-zA-Z0-9-]{1,80})\/(.+)$/);
 if(scoped){u.pathname='/api/review-rooms/'+scoped[3];u.searchParams.set('classroom',scoped[1]);u.searchParams.set('task',scoped[2]);}
 if(!u.pathname.startsWith('/api/review-rooms'))return null;const b=env.BUCKET,user=request.headers.get('oai-authenticated-user-id'),email=(request.headers.get('oai-authenticated-user-email')||'').toLowerCase();
try{
 if(scoped && !/^[a-zA-Z0-9-]{1,80}(?:\/|$)/.test(scoped[3]))throw new RoomError('找不到课程作品。',404);
 if(u.pathname==='/api/review-rooms'&&request.method==='GET'){
   const kind=u.searchParams.get('kind')||'',view=u.searchParams.get('view')||'all',query=(u.searchParams.get('q')||'').trim().slice(0,100);
   const paged=u.searchParams.has('kind')||u.searchParams.has('view')||u.searchParams.has('q')||u.searchParams.has('cursor');
   if(!['','final','concept'].includes(kind)||!['mine','received','trash','all'].includes(view))throw new RoomError('评阅目录筛选无效。');
   let after=null;
   if(u.searchParams.has('cursor')){
     try{after=JSON.parse(u.searchParams.get('cursor'))}catch{}
     if(!after||!valid(after.id)||typeof after.createdAt!=='string'||after.createdAt.length>35)throw new RoomError('评阅目录页码无效。');
   }
   let nextCursor=null;
   const rooms=[],indexAvailable=paged&&typeof b.reviewDirectory==='function';
   const ids=indexAvailable?[]:(await read(b,prefix+'review-rooms.json'))?.value||[];
   async function collect(id){
     const record=await read(b,roomKey(id));if(!record)return;
     try{
       const r=record.value,role=access(r,user),final=r.kind==='final';
       if(kind&&kind!==(final?'final':'concept')||query&&!r.title.toLowerCase().includes(query.toLowerCase())||
          view==='mine'&&(role!=='owner'||r.trashedAt)||view==='received'&&role==='owner'||view==='trash'&&(!r.trashedAt||role!=='owner'))return;
       const latest=final?versionSummaries(r).at(-1):r.version;
       const comments=final?r.comments.filter(c=>finalEntryVersion(r,c)===latest.id):r.comments;
       const verdicts=final?finalVerdicts(r,latest.id):[];
       const teacherNotes=final&&role==='reviewer'?r.comments.filter(row=>row.authorId===user&&row.requiresReply!==false):[];
       const recheck=teacherNotes.find(row=>row.status==='待复核');
       const otherPending=teacherNotes.find(row=>row.status!=='已完成');
       const reviewed=final&&role==='reviewer'&&finalVerdictHistory(r,latest.id).some(v=>v.authorId===user);
       const reviewTask=final&&role==='reviewer'?{status:recheck?'recheck':reviewed&&!otherPending?'done':'review',
         versionId:recheck?finalEntryVersion(r,recheck):latest.id,...(recheck?{commentId:recheck.id}:{})}:null;
       rooms.push({id,title:r.title,projectName:r.version.snapshot.name,versionNumber:latest.number,course:r.course?.name||'',createdAt:r.createdAt,
         role,kind:r.kind||'concept',trashedAt:r.trashedAt,verdict:verdicts.at(-1)?.decision||'',comments:comments.length,
         ...(final?{verdicts,pending:r.comments.filter(c=>c.requiresReply!==false&&c.status!=='已完成').length,...(reviewTask?{reviewTask}:{})}:{}),tasks:await taskSummary(b,prefix,r,role,user)});
     }catch{}
   }
   if(indexAvailable){
     let scan=after,done=false;
     while(!done){
       const rows=b.reviewDirectory(user,{after:scan,kind,view,query,limit:31});
       for(const row of rows){
         if(rooms.length===30){nextCursor=JSON.stringify(scan);done=true;break}
         await collect(row.id);
         scan=row;
       }
       if(rows.length<31)done=true;
     }
   }else{
     for(const id of ids)await collect(id);
     if(paged){
       rooms.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))||b.id.localeCompare(a.id));
       const rows=rooms.filter(r=>!after||r.createdAt<after.createdAt||r.createdAt===after.createdAt&&r.id<after.id);
       rooms.splice(0,rooms.length,...rows.slice(0,30));
       if(rows.length>30)nextCursor=JSON.stringify({id:rooms.at(-1).id,createdAt:rooms.at(-1).createdAt});
     }
   }
   return json(paged?{rooms,nextCursor}:{rooms});
 }
 if(u.pathname==='/api/review-rooms'&&request.method==='POST'){const data=await readJson(request,192*1024),state=await read(b,prefix+'state.json');
   if(data.kind==='final'){
     if(data.requestId){
       if(!valid(data.requestId))throw new RoomError('提交编号无效。');
       const existing=await read(b,roomKey(data.requestId));
       if(existing){
         if(existing.value.owner!==user||existing.value.kind!=='final')throw new RoomError('提交编号已使用。',409);
         await index(b,prefix,existing.value.id);
        return json({room:await viewFor(b,prefix,existing.value,'owner',user),etag:existing.etag});
       }
     }
      const work=await createFinalSubmission(b,prefix,data,state?.value);
     if(data.requestId)work.id=data.requestId;
     const room={...work,owner:user,ownerPrefix:prefix,members:[],invites:[],comments:[]};
     if(data.courseTemplateId){
       const template=await courseTemplate(b,data.courseTemplateId);
       if(!template)throw new RoomError('课程任务不存在。',404);
       const {owner,reviewer,id,name,brief,materials,deadline,rubric}=template;
       room.course={id,name,brief,focus:materials,deadline,rubric,reviewer};
       if(owner!==user)room.invites.push({id:crypto.randomUUID(),role:'reviewer',email:'',targetUser:owner,perspective:'教师',
         inviterName:decodeURIComponent(request.headers.get('oai-authenticated-user-name')||'').slice(0,80)||'作品作者',
         createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+30*86400000).toISOString(),revoked:false});
     }
     const saved=await write(b,roomKey(room.id),null,room);
     await index(b,prefix,room.id);
      return json({room:await viewFor(b,prefix,room,'owner',user),etag:saved.etag},201);
   }
   const p=state?.value.projects.find(p=>p.id===data.projectId&&!p.trashedAt),v=p?.versions.find(v=>v.id===data.versionId);if(!v)throw new RoomError('请先保存并选择一个不可变阶段版本。',404);const id=crypto.randomUUID(),room={id,title:required(data.title,100),owner:user,ownerPrefix:prefix,projectId:p.id,course:structuredClone(state.value.course),version:structuredClone(v),members:[],invites:[],comments:[],createdAt:new Date().toISOString()};const r=await write(b,roomKey(id),null,room);await index(b,prefix,id);return json({room:present(room,'owner',user),etag:r.etag},201)}
 if(u.pathname==='/api/review-rooms/invitations'&&request.method==='GET'){
   return json({invitations:email&&b.pendingReviewInvites?b.pendingReviewInvites(user):[]});
 }
 const acceptBound=u.pathname.match(/^\/api\/review-rooms\/([a-zA-Z0-9-]{1,80})\/accept-invitation$/);
 if(!scoped&&(u.pathname==='/api/review-rooms/accept'||acceptBound)&&request.method==='POST'){
   const data=await readJson(request,4000);
   let ref,tokenHash;
   if(acceptBound){
     if(!valid(data.inviteId)||!email)throw new RoomError('请登录指定的导师账号。',403);
     ref={value:{roomId:acceptBound[1]}};
   }else{
     if(typeof data.token!=='string'||!/^[a-f0-9]{48}$/.test(data.token))throw new RoomError('邀请链接无效。',404);
     tokenHash=await digest(data.token);
     ref=await read(b,'review-invites/'+tokenHash+'.json');
     if(!ref)throw new RoomError('邀请链接不存在。',404);
   }
   const old=await read(b,roomKey(ref.value.roomId));
   if(!old)throw new RoomError('评审室不存在。',404);
   const room=old.value,invite=room.invites.find(i=>acceptBound?i.id===data.inviteId:i.tokenHash===tokenHash);
   if(room.trashedAt||!invite||invite.revoked||Date.parse(invite.expiresAt)<=Date.now())throw new RoomError('邀请已过期、被撤销或作品暂不可评阅。',403);
   if((acceptBound&&(room.kind!=='final'||invite.targetUser!==user))||invite.targetUser&&(!email||invite.targetUser!==user))
     throw new RoomError('请使用邀请中指定的导师账号。',403);
   if(invite.email&&invite.email!==email)throw new RoomError('请使用邀请中指定并已确认的邮箱账号。',403);
   if(room.owner!==user&&!room.members.some(m=>m.user===user&&m.inviteId===invite.id)){
     room.members=room.members.filter(m=>m.user!==user);
     room.members.push({user,inviteId:invite.id,joinedAt:new Date().toISOString()});
     await write(b,roomKey(room.id),old,room);
   }
   await index(b,prefix,room.id);
   return json({roomId:room.id,kind:room.kind||'concept'});
 }
 const m=u.pathname.match(/^\/api\/review-rooms\/([a-zA-Z0-9-]{1,80})(?:\/(invites|revoke|comments|reply|resolve|versions|read-tasks|verdict|refresh-model|files|models|trash)(?:\/([a-zA-Z0-9-]{1,80}))?)?$/);
 const revisionPath=u.pathname.match(/^\/api\/review-rooms\/([a-zA-Z0-9-]{1,80})\/versions\/([a-zA-Z0-9-]{1,80})(?:\/(files|models|evidence|ai-views)\/([a-zA-Z0-9-]{1,80})(?:\/([a-zA-Z0-9-]{1,80}))?)?$/);
 const housePath=u.pathname.match(/^\/api\/review-rooms\/([a-zA-Z0-9-]{1,80})\/versions\/([a-zA-Z0-9-]{1,80})\/house-plan(?:\/(view|download|draft|trace))?$/);
 if(!m&&!revisionPath&&!housePath)throw new RoomError('评审接口不存在。',404);
 const old=await read(b,roomKey((housePath||revisionPath||m)[1]));if(!old)throw new RoomError('评审室不存在。',404);const room=old.value;
 const grant=scoped?await classroomGrant(b,u,user,room):null;
 if(scoped&&!grant)throw new RoomError('你没有此课程版本的评阅权限。',403);
 const role=grant?.role||access(room,user);
 const renderView=(versionId)=>viewFor(b,prefix,room,role,user,versionId,grant);
 const requireVersion=id=>{if(grant&&!grant.versions.includes(id))throw new RoomError('此版未授予课程评阅权限。',403);return id};
 const concept=room.kind!=='final';
 if(housePath){
   if(concept)throw new RoomError('仅作品评阅可以挂载户型设计器。',404);
   const version=await finalVersion(b,room,requireVersion(housePath[2]));
   const action=housePath[3];
   if(request.method==='GET'&&['view','download'].includes(action)){
     const draft=u.searchParams.get('draft');
     if(draft&&role!=='owner')throw new RoomError('只有作品作者能打开户型草稿。',403);
     const plan=draft?await houseDraft(b,room,version,draft):await publishedHouse(b,room,version);
     if(!plan)throw new RoomError('该版本尚未发布户型设计器。',404);
     const template=typeof env.HOUSE_PLAN_TEMPLATE==='function'?await env.HOUSE_PLAN_TEMPLATE():env.HOUSE_PLAN_TEMPLATE;
     return renderHousePlan(template,plan,action==='download');
   }
   if(request.method==='POST'&&(!action||action==='draft'||action==='trace')){
     if(role!=='owner'||room.owner!==user)throw new RoomError('请由作品作者挂载户型设计器。',403);
     if(room.trashedAt)throw new RoomError('请先恢复回收站中的作品。',409);
     if(action==='trace'){
       if(await publishedHouse(b,room,version))throw new RoomError('此版已有户型设计器。',409);
       const data=await readJson(request,2400000);
       houseSource(version,data);
       if(typeof env.HOUSE_DRAWING_READER!=='function')throw new RoomError('图纸读取器暂不可用，可以直接在底图上描墙。',503);
       const {bytes}=reviewImageBytes(data.image,2300000);
       try{return json({trace:await env.HOUSE_DRAWING_READER(bytes,request.signal)});}
       catch(error){throw new RoomError(error.status?error.message:'图纸读取器暂不可用，可以直接在底图上描墙。',error.status||503);}
     }
     const data=await readJson(request,action==='draft'?192*1024:4000);
     if(action==='draft'){
       if(await publishedHouse(b,room,version))throw new RoomError('此版已有户型设计器。',409);
       const draft=await importHouseSpec(b,room,version,data);
       return json({draft:houseSummary(draft)},201);
     }
     const plan=await publishHouse(b,room,version,data.draftId);
     return json({housePlan:houseSummary(plan)});
   }
   throw new RoomError('户型设计器接口不存在。',404);
 }
 if(revisionPath){
   if(request.method!=='GET')throw new RoomError('共享版本接口不存在。',404);
   const version=await (concept?sharedRevision:finalVersion)(b,room,requireVersion(revisionPath[2]));
   if(!revisionPath[3])return json({version});
   if(!concept&&['evidence','ai-views'].includes(revisionPath[3]))return await finalEvidence(b,room,version,...revisionPath.slice(3));
   if(revisionPath[5]||!['files','models'].includes(revisionPath[3]))throw new RoomError('版本材料接口不存在。',404);
   const f=concept?version.snapshot.files.find(f=>f.id===revisionPath[4]):finalFile(role==='peer'?{...room,comments:[]}:room,version,revisionPath[4]);
   return await roomFile(b,room,f,revisionPath[3]);
 }
 if(!m[2]&&request.method==='GET'){
   const requested=u.searchParams.get('version');
   const versionId=requireVersion(requested==='latest'?(grant?.latest||finalLatest(room)):requested||grant?.latest||room.version.id);
   const view=await renderView(versionId);
   if(!concept)Object.assign(view,await finalAiState(b,room,view.version.id,role==='owner'||grant?.role==='reviewer'?prefix:null));
   return json({room:view,etag:old.etag});
 }
 if(['files','models'].includes(m[2])&&request.method==='GET'){
   if(grant)throw new RoomError('请从授予的课堂版本打开材料。',403);
   const f=concept?room.version.snapshot.files.find(f=>f.id===m[3]):finalFile(room,await finalVersion(b,room),m[3]);
   return await roomFile(b,room,f,m[2]);
 }
 if(request.method!=='POST')throw new RoomError('不支持此操作。',405);
 const data=await readJson(request,!concept&&m[2]==='versions'?192*1024:64000);
 if(m[2]==='trash'){
   if(concept||role!=='owner')throw new RoomError('只有作品作者可以移入或移出回收站。',403);
   if(typeof data.trashed!=='boolean')throw new RoomError('请指定回收站状态。');
   if(!!room.trashedAt===data.trashed)return json({trashedAt:room.trashedAt||null,etag:old.etag});
   if(request.headers.get('If-Match')!==old.etag)throw new RoomError('评阅记录已更新，请刷新后重试。',409);
   if(data.trashed)room.trashedAt=new Date().toISOString();else delete room.trashedAt;
   const saved=await write(b,roomKey(room.id),old,room);
   return json({trashedAt:room.trashedAt||null,etag:saved.etag});
 }
 if(room.trashedAt)throw new RoomError('请先恢复回收站中的作品。',409);
 if(m[2]==='read-tasks'){
   if(!concept)throw new RoomError('此评审室没有概念讨论待办。',404);
   await markTasksRead(b,prefix,room,role,user,data.eventIds);
   return json({taskSummary:await taskSummary(b,prefix,room,role,user)});
 }
 const tracked=['versions','comments','reply','resolve','verdict'].includes(m[2])&&data.requestId!==undefined;
 const versionId=concept?undefined:requireVersion(data.versionId||grant?.latest||room.version.id);
 if(role==='peer'&&m[2]!=='comments')throw new RoomError('同伴可以提交互评意见。',403);
 const operation=tracked?{user,action:m[2],id:data.requestId,digest:await digest(JSON.stringify(data))}:null;
 if(operation){
   if(!valid(operation.id))throw new RoomError('操作编号无效。');
   const previous=room.operations?.find(item=>item.user===user&&item.action===operation.action&&item.id===operation.id);
   if(previous){
     if(previous.digest!==operation.digest)throw new RoomError('该操作编号已用于不同内容，请重新提交。',409);
     return json({room:await renderView(!concept&&m[2]==='versions'?previous.digest.slice(0,40):versionId),etag:old.etag});
   }
 }
 if(m[2]==='versions'){
   if(role!=='owner')throw new RoomError('只有作品作者可以共享后续版本。',403);
   if(!concept&&!operation)throw new RoomError('修订提交需要操作编号。');
   if(concept&&versionSummaries(room).some(version=>version.id===data.projectVersionId))return json({room:await viewFor(b,prefix,room,role,user),etag:old.etag});
 }
 if(request.headers.get('If-Match')!==old.etag)throw new RoomError('讨论已更新，请刷新评审室后重试。',409);
 if(m[2]==='versions'){
   if(concept)await addRevision(b,room,data.projectVersionId);
   else await addFinalVersion(b,room,data,operation.digest.slice(0,40),data.drawingVersionId?(await read(b,prefix+'state.json'))?.value:undefined);
 }
 else if(m[2]==='refresh-model'){
   if(room.kind!=='final'||role!=='owner')throw new RoomError('需要作品所有者权限。',403);
   const version=await finalVersion(b,room,versionId);
   const f=version.snapshot.files.find(f=>f.id===data.fileId&&f.type==='skp');
   if(!f)throw new RoomError('模型不属于这件作品。',404);
   if(f.conversion?.status!=='ready'){
     const conversion=await modelSnapshot(b,prefix,f.id);
     room.versionModels={...room.versionModels,[version.id]:{...room.versionModels?.[version.id],[f.id]:conversion}};
   }
 }
 else if(m[2]==='verdict'){
   if(room.kind!=='final'||role!=='reviewer')throw new RoomError('需要受邀教师权限。',403);
   if(!['已评阅','需补充','需修改'].includes(data.decision))throw new RoomError('请选择审查结论。');
   await finalVersion(b,room,versionId);
   const author=decodeURIComponent(request.headers.get('oai-authenticated-user-name')||'').slice(0,80)||'受邀教师';
   let rubric;
   try{rubric=makeReviewRubric(data.rubric)}catch(error){throw new RoomError(error.message)}
   const verdict={versionId,authorId:user,...(rubric?{rubric}:{}),decision:data.decision,text:required(data.text,4000),author,createdAt:new Date().toISOString(),
     openCommentIds:room.comments.filter(row=>finalEntryVersion(room,row)===versionId&&row.authorId===user&&row.requiresReply!==false&&row.status!=='已完成').map(row=>row.id)};
   if(data.decision!=='已评阅'){
     if(room.comments.length>=150)throw new RoomError('本场讨论已达到上限。');
     room.comments.push({id:crypto.randomUUID(),versionId,authorId:user,text:verdict.text,source:'project',status:'待回应',kind:'修改任务',author:'受邀教师',authorName:author,createdAt:verdict.createdAt,events:[],replies:[]});
   }
   room.verdicts=[...(room.verdicts?.length?room.verdicts:room.verdict?[room.verdict]:[]),verdict];
   if(room.verdicts.length>100)throw new RoomError('本场评语已达到上限。');
 }
 else if(m[2]==='invites'){if(room.kind==='final'&&data.role==='reviewer'&&data.perspective!=='教师')throw new RoomError('终评由受邀教师评阅。');if(role!=='owner')throw new RoomError('只有项目所有者可以创建邀请。',403);if(!['reviewer','viewer'].includes(data.role))throw new RoomError('邀请角色无效。');const mentor=data.mentorId?await findMentor(b,prefix,data.mentorId):null;if(data.mentorId&&(!mentor||data.role!=='reviewer'||data.perspective!=='教师'))throw new RoomError('请选择导师名单中的评审者。');const boundEmail=mentor?'':String(data.email||'').trim().toLowerCase();if(boundEmail&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(boundEmail))throw new RoomError('请输入有效的受邀邮箱。');if(data.role==='reviewer'&&!boundEmail&&!mentor)throw new RoomError('请选择导师或填写评审者邮箱。');if(room.invites.filter(i=>!i.revoked).length>=30)throw new RoomError('请先撤销不再使用的邀请。');const days=Number(data.days);if(![1,7,30].includes(days))throw new RoomError('请选择有效期限。');const token=Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>x.toString(16).padStart(2,'0')).join(''),tokenHash=await digest(token),invite={id:crypto.randomUUID(),tokenHash,role:data.role,email:boundEmail,...(mentor?{targetUser:mentor.user,mentorName:mentor.name,inviterName:decodeURIComponent(request.headers.get('oai-authenticated-user-name')||'').slice(0,80)||'作品作者'}:{}),perspective:['教师','同伴','使用者'].includes(data.perspective)?data.perspective:'教师',expiresAt:new Date(Date.now()+days*86400000).toISOString(),createdAt:new Date().toISOString(),revoked:false};if(!concept)await finalVersion(b,room,versionId);room.invites.push(invite);const r=await write(b,roomKey(room.id),old,room);await write(b,'review-invites/'+tokenHash+'.json',null,{roomId:room.id});return json({room:await viewFor(b,prefix,room,role,user,versionId),etag:r.etag,inviteUrl:u.origin+'/#/invite/'+token},201)}
 else if(m[2]==='revoke'){if(role!=='owner')throw new RoomError('只有项目所有者可以撤销邀请。',403);const invite=room.invites.find(i=>i.id===data.inviteId);if(!invite)throw new RoomError('邀请不存在。',404);if(!concept)await finalVersion(b,room,versionId);invite.revoked=true}
 else if(m[2]==='comments'){
 if(!['reviewer','peer'].includes(role))throw new RoomError('请由受邀评审者提出问题；项目所有者可回应。',403);
 if(room.comments.length>=150)throw new RoomError('此评审室讨论条数已达到上限。');
 const version=await (concept?sharedRevision:finalVersion)(b,room,versionId||data.versionId||room.version.id);
 const anchor=concept?conceptAnchor(version,data.anchor):null;
 const source=required(data.source,160);
 if(anchor?.optionId&&source!=='option-'+anchor.optionId)throw new RoomError('批注对象与方案不一致。');
 const paragraphIds=version.snapshot.report.split(/\n\s*\n/).filter(Boolean).map((_,i)=>'report-'+(i+1));
 const workflowIds=version.snapshot.workflow?[1,2,3,4,5,6].map(n=>'workflow-'+n):[];
 const optionIds=(version.snapshot.workflow?.options||[]).map(o=>'option-'+o.id);
 const file=version.snapshot.files.find(f=>f.id===source);
 const houseSource=source==='house-plan'&&!concept&&await publishedHouse(b,room,version);
 if(source!=='project'&&!houseSource&&!(source==='drawing'&&!concept&&version.snapshot.drawing)&&!optionIds.includes(source)&&!workflowIds.includes(source)&&!paragraphIds.includes(source)&&!file)throw new RoomError('所选位置不属于这个版本。');
 const text=required(data.text,4000),commentId=crypto.randomUUID();
 let point=null,imagePoint=null,drawingPoint=null;
 if(data.drawingPoint){
   const mark=data.drawingPoint;
   if(concept||source!=='drawing'||!version.snapshot.drawing||data.point||data.imagePoint||!['plan','axon'].includes(mark.view)||
      ![mark.x,mark.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1))throw new RoomError('概念方案定位无效。');
   drawingPoint={view:mark.view,x:mark.x,y:mark.y};
 }
 if(data.point){
   const resultId=file?.conversion?.resultId;
   const coords=v=>Array.isArray(v)&&v.length===3&&v.every(x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<1e10);
   if(file?.type!=='skp'||!resultId||data.point.resultId&&data.point.resultId!==resultId||!coords(data.point.position)||!coords(data.point.camera?.position)||!coords(data.point.camera?.target))throw new RoomError('模型定位数据无效。');
   point={position:data.point.position,camera:{position:data.point.camera.position,target:data.point.camera.target},...(!concept?{resultId}:{})};
   if(!concept&&data.point.thumbnail){
     const image=reviewImageBytes(data.point.thumbnail,37500);
     await b.put(evidenceKey(room,version.id,commentId),image.bytes,{httpMetadata:{contentType:image.type}});
     point.imageId=commentId;
   }
 }
 if(data.imagePoint){
   const v=data.imagePoint,pdf=file?.type==='pdf'&&Number.isInteger(v.page)&&v.page>=1&&v.page<=(file.pdfPageCount||2000);
   if(data.point||!file||(!pdf&&!['jpg','png'].includes(file.type))||!['x','y'].every(k=>typeof v[k]==='number'&&Number.isFinite(v[k])&&v[k]>=0&&v[k]<=1))throw new RoomError('图纸定位数据无效。');
   const region=v.region;
   if(region!==undefined&&(!region||!Number.isFinite(region.width)||!Number.isFinite(region.height)||region.width<.005||region.height<.005||v.x+region.width>1.0000001||v.y+region.height>1.0000001))throw new RoomError('批注框必须位于图纸内。');
   imagePoint={x:v.x,y:v.y,...(pdf?{page:v.page}:{}),...(region?{region:{width:region.width,height:region.height}}:{})};
 }
 room.comments.push({id:commentId,versionId:version.id,authorId:user,...(anchor?{anchor}:{}),text,task:String(data.task||'').slice(0,1000),source,point,imagePoint,...(drawingPoint?{drawingPoint}:{}),
   authorName:decodeURIComponent(request.headers.get('oai-authenticated-user-name')||'').slice(0,80),kind:['问题','批注','修改任务'].includes(data.kind)?data.kind:'问题',
   ...(!concept&&data.requiresReply===false?{requiresReply:false}:{}),status:!concept&&data.requiresReply===false?'建议':'待回应',
   author:grant?(role==='peer'?'同伴':'课程教师'):'受邀'+(room.invites.find(i=>i.id===room.members.find(m=>m.user===user)?.inviteId)?.perspective||'教师'),createdAt:new Date().toISOString(),events:[],replies:[]});
 }
 else if(m[2]==='reply'){if(role!=='owner')throw new RoomError('只有项目所有者可以提交学生回应。',403);const c=room.comments.find(c=>c.id===data.commentId);if(!c)throw new RoomError('问题不存在。',404);if(c.replies.length>=30)throw new RoomError('此问题的回应已达到上限。');if((c.events||[]).length>=80)throw new RoomError('此问题的讨论已达到上限，请另建下一轮评审。');const files=[];
 if(!concept&&finalEntryVersion(room,c)!==versionId)throw new RoomError('意见不属于此提交版本。',404);
 if(data.files?.length){
   if(room.kind!=='final'||!Array.isArray(data.files)||data.files.length>3)throw new RoomError('最多补交三份终评材料。');
   for(const item of data.files){if(!valid(item?.id))throw new RoomError('材料编号无效。');const obj=await b.head(prefix+'files/'+item.id);if(obj?.customMetadata?.purpose!=='final')throw new RoomError('无权分享此材料。',403);files.push({id:item.id,name:decodeURIComponent(obj.customMetadata.name),type:obj.customMetadata.type,...(obj.customMetadata.type==='skp'?{conversion:await modelSnapshot(b,prefix,item.id)}:{})})}
 }
 const revision=data.responseVersionId?await (concept?sharedRevision:finalVersion)(b,room,data.responseVersionId):null;
 if(!concept&&revision?.id===versionId)throw new RoomError('请选择另一版已经提交的作品。');
 let responseMaterial;
 if(!concept&&data.responseMaterial){
   const ref=data.responseMaterial,file=revision?.snapshot.files.find(row=>row.id===ref.fileId);
   if(!file)throw new RoomError('改稿材料不属于所选修订版。');
   const coords=v=>Array.isArray(v)&&v.length===3&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<1e10);
   if(ref.camera&&(file.type!=='skp'||file.conversion?.resultId!==ref.resultId||!coords(ref.camera.position)||!coords(ref.camera.target)))
     throw new RoomError('改稿模型视角已改变。');
   if(ref.page!==undefined&&(file.type!=='pdf'||!Number.isInteger(ref.page)||ref.page<1||ref.page>(file.pdfPageCount||2000)))
     throw new RoomError('改稿图页无效。');
   responseMaterial={fileId:file.id,...(ref.page?{page:ref.page}:{}),
     ...(ref.camera?{camera:{position:ref.camera.position,target:ref.camera.target},resultId:ref.resultId}:{})};
 }
 if(data.decision!==undefined&&!['adopt','partial','defer','retain'].includes(data.decision))throw new RoomError('请选择有效的回应判断。');
 if(concept&&data.responseAnchor&&!revision)throw new RoomError('须先附上已经共享的改稿。');
 const responseAnchor=concept&&revision?conceptAnchor(revision,data.responseAnchor):null;
 c.replies.push({id:crypto.randomUUID(),text:required(data.text,4000),createdAt:new Date().toISOString(),
   ...(files.length?{files}:{}),...(data.decision?{decision:data.decision}:{}),...(responseMaterial?{responseMaterial}:{}),
   ...(revision?{responseVersionId:revision.id}:{}),...(responseAnchor?{responseAnchor}:{})});
 if(concept||c.requiresReply!==false){
   c.status='待复核';c.events=[...(c.events||[]),{id:crypto.randomUUID(),role:'项目所有者',status:'待复核',at:new Date().toISOString()}];
 }
 }
 else if(m[2]==='resolve'){if(role!=='reviewer')throw new RoomError('只有受邀评审者可以复核。',403);const c=room.comments.find(c=>c.id===data.commentId);if(!c||!['继续修改','已完成'].includes(data.status))throw new RoomError('问题或处理状态无效。');
 if(!concept&&finalEntryVersion(room,c)!==versionId)throw new RoomError('意见不属于此提交版本。',404);
 if(!grant&&c.authorId&&c.authorId!==user)throw new RoomError('请由原提问者复核此问题。',403);
 if(c.requiresReply===false)throw new RoomError('建议项不需要复核。',409);
 if(c.authorId&&c.status!=='待复核')throw new RoomError('学生回应后即可复核。',409);
 if((c.events||[]).length>=80)throw new RoomError('此问题的讨论已达到上限，请另建下一轮评审。');c.status=data.status;c.events=[...(c.events||[]),{id:crypto.randomUUID(),role:'受邀'+(room.invites.find(i=>i.id===room.members.find(m=>m.user===user)?.inviteId)?.perspective||'教师'),status:data.status,at:new Date().toISOString()}]}
 else throw new RoomError('评审接口不存在。',404);
 if(operation)room.operations=[...(room.operations||[]),operation].slice(-1500);
 const saved=await write(b,roomKey(room.id),old,room);
 return json({room:await renderView(!concept&&m[2]==='versions'?operation.digest.slice(0,40):versionId),etag:saved.etag});
}catch(error){
 if(error instanceof RoomError)return json({error:error.message},error.status);
 if(error instanceof SyntaxError)return json({error:'请求格式无效。'},400);
 if(error.message.includes('容量限制'))return json({error:error.message},413);
 return json({error:'评审操作暂时未完成，请稍后重试。'},500);
}}
