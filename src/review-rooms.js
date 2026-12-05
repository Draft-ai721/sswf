import {createConversions,MODEL_STATUS} from './conversion-client.js';
import {mountPdfSheet,pdfSheet} from './final-pdf.js';
import {conceptDesk,conceptDrawing,decisions,pointOnConceptDrawing,revisionBase,taskLabels} from './concept-room.js';
import {finalList,finalDesk,uploadFinalFiles,finalRevisionFields,finalRevisionData,finalVersionUrl} from './final-review.js';
import {workflowSections} from './workflow-report.js';
import {DESIGN_STAGES} from '../shared/design-workflow.js';
import {downloadRoomReport} from './reports.js';
import {downloadFinalReport} from './final-archive.js';
import {mountMentorPicker} from './mentor-accounts.js';
import {drawingCompareFields,mountDrawingCompare} from './review-drawing-compare.js';
import {mountUploadResume} from './final-upload-resume.js';
import {aiSelectionFields,chosenReviewSources} from './review-ai-selection.js';
import {reviewCriteria} from '../shared/review-rubric.js';
import {esc,category} from './materials.js';
const date=s=>new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
import {reviewEndpoint} from './classroom-links.js';
import {finalDrawingComparisonFields,mountFinalDrawingComparison} from './final-drawing.js';
import {currentHouseCrop,mountHouseCrop,watchHouseCropSource} from './house-drawing-crop.js';
import {drawingEditorMarkup,mountDrawingEditor,readDrawingSource,readHouseDrawingCanvas,runDrawingPipeline} from './review-house-drawing.js';
import {aiHouseDraftSummary,draftHouseMarkup,houseDraftFromForm,houseEndpoint,houseSetupFields} from './review-house-plan.js';
import {mountFinalImport} from './final-import.js';
import {canMarkDrawing,drawingPin,drawingRegionToggle,mountDrawingMarks} from './review-image-annotations.js';
const roles={owner:'项目所有者',reviewer:'受邀评审者',viewer:'只读访客'};
export function createReviewRooms({api,project,projects,save,etag,replaceState,modal,toast,render,closeModal,account=()=>'',captureForSubmission}){
 let closePdf=null,pdfPage=1,finalTab='teacher', aiPending=new Set(), navigation=0;
 const aiRequests=new Map();
 const replyViews=new Map(),aiViews=new Map();
 const viewKey=(room,version,file)=>[room,version,file].join('/');
 const storedKey=(room,version,file)=>'studio-review-view/'+encodeURIComponent(account())+'/'+viewKey(room,version,file);
 function savedEvidence(room,version,file){
   const key=viewKey(room,version,file);
   if(aiViews.has(key))return aiViews.get(key);
   if(!account())return null;
   try{
     const entry=JSON.parse(sessionStorage.getItem(storedKey(room,version,file)));
     if(entry?.fileId===file){
       aiViews.set(key,entry);replyViews.set(key,{resultId:entry.resultId,camera:entry.camera});return entry;
     }
   }catch{}
   return null;
 }
 let listView={kind:'final',view:'mine'},listCursor=null,searchTerm='',pendingInvites=[];
 let list=null,listLoading=false,record=null,recordId=null,loading=false,error='',listError='',selected='report',discussionFilter='all',viewer=null,mountId=0;
 let activeRevision=null,revisionRequest=0,readingRevision=false,optionId='',mode='plan',anchor=null;
 let comparison=null,referenceViewer=null;
 let camera={yaw:Math.PI/4,pitch:Math.PI/6};
 const viewing=()=>record&&{
   ...record.room,
   ...(activeRevision?{version:activeRevision,revisionSelected:true}:{})
 };
 const forMaterial=()=>{const r=viewing();return r&&{...r,comments:r.comments.filter(c=>!c.versionId?r.version.id===record.room.version.id:c.versionId===r.version.id)}};
 const roomUrl=id=>reviewEndpoint(id||record.room.id);
 const finalView=(id,version)=>api(roomUrl(id)+'?version='+encodeURIComponent(version));
 const aiKey=r=>r.id+'-'+r.version.id;
 function clearDrawing(){optionId='';mode='plan';anchor=null;camera={yaw:Math.PI/4,pitch:Math.PI/6}}
 async function readVersion(versionId,r=record.room){
   return versionId===r.version.id?r.version:(await api(roomUrl(r.id)+'/versions/'+encodeURIComponent(versionId))).version;
 }
 async function selectVersion(versionId,onReady){
   const roomId=record.room.id,stamp=++revisionRequest;
   readingRevision=true;render();
   try{
     const version=await readVersion(versionId);
     if(record?.room.id!==roomId||stamp!==revisionRequest)return;
     activeRevision=version.id===record.room.version.id?null:version;
     selected='report';pdfPage=1;clearDrawing();
     onReady?.();
   }finally{
     if(record?.room.id===roomId&&stamp===revisionRequest){readingRevision=false;render()}
   }
 }
 async function selectFinalVersion(versionId,keepSelection=false){
   const id=record.room.id,stamp=++revisionRequest;
   readingRevision=true;render();
   try{
     const next=await finalView(id,versionId);
     if(recordId!==id||stamp!==revisionRequest)return;
     record=next;
     if(!keepSelection){selected='report';pdfPage=1;comparison=null}
   }finally{
     if(recordId===id&&stamp===revisionRequest){readingRevision=false;render()}
   }
 }
 function showAnchor(next){
   if(!next||next.kind==='general')return;
   selected='concept-plan';anchor=next;mode=next.kind;optionId=next.optionId;
   if(next.view.camera)camera={...next.view.camera};
 }
 function shareForm(){
   const r=record.room,p=projects().find(p=>p.id===r.projectId);
   const available=(p?.versions||[]).filter(v=>!r.versions.some(shared=>shared.id===v.id)).reverse();
   const safeTitle=p?esc(p.name):'关联项目';
   modal('共享改后版本','选择已有快照，或将当前工作稿保存为固定版本后共享。',`
     ${available.length?`<form id="room-share-revision-form" class="submission-fields"><label>待共享版本<select name="versionId">
     ${available.map(v=>`<option value="${esc(v.id)}">V${v.number} · ${esc(v.label)}</option>`).join('')}</select></label>
     <button class="btn primary" type="submit">共享这个版本</button></form>`:''}
     ${p?`<form id="room-capture-revision-form" class="submission-fields"><p>从「${safeTitle}」保存一份快照。</p>
     <label>版本名称<input name="label" required maxlength="100"></label><label>改了什么<textarea name="note" required maxlength="4000"></textarea></label>
     <button class="btn secondary" type="submit">保存工作稿并共享</button></form>`:'<p>找不到关联项目的可共享版本。</p>'}`);
 }
 async function shareRevision(form,data){
   const r=record.room;
   let versionId=form._versionId||data.versionId;
   if(form.id==='room-capture-revision-form'&&!versionId){
     await save();
     const response=await api('/api/snapshots',{method:'POST',headers:{'If-Match':etag()},body:JSON.stringify({
       projectId:r.projectId,kind:'stage',label:data.label,note:data.note
     })});
     replaceState(response.state,response.etag);
     versionId=form._versionId=response.versionId;
   }
   if(record?.room.id!==r.id)throw Error('讨论室已切换，请重新打开共享窗口。');
   await mutate('versions',{projectVersionId:versionId,requestId:form._requestId||=crypto.randomUUID()});
   closeModal();
   await selectVersion(versionId);
   toast('已向此讨论室共享固定版本。');
 }
 function alignReply(source,original,revision,explicitOption){
   if(!source?.optionId)return null;
   const options=revision.snapshot.workflow?.options||[];
   const option=options.find(o=>o.id===(explicitOption??source.optionId));
   if(!option?.plan)return null;
   const origin=original.snapshot.workflow?.options.find(o=>o.id===source.optionId)?.plan.spaces.find(s=>s.id===source.spaceId);
   const lineage=origin?.sourceSpaceId||origin?.id;
   const space=lineage&&option.plan.spaces.find(s=>(s.sourceSpaceId||s.id)===lineage);
   const result={...source,versionId:revision.id,optionId:option.id,spaceId:space?.id};
   if(result.kind==='mass'&&space)result.xyz=[...result.xyz.slice(0,2),space.height];
   return result;
 }
 function replyForm(id){
   const r=record.room,c=r.comments.find(c=>c.id===id);
   if(!c)return;
   modal('用作品证据回应',esc(c.text),`<form id="room-reply-form" data-id="${esc(c.id)}" class="submission-fields">
     <label>我的回答、判断与下一步修改<textarea name="text" required maxlength="4000" placeholder="说明依据或下一步修改"></textarea></label>
     ${r.kind==='final'?`<label>处理意见<select name="decision">${Object.entries(decisions).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select></label>
      <label>关联改稿版本<select name="responseVersionId"><option value="">仅回应文字</option>${r.versions.filter(v=>v.id!==r.version.id).map(v=>`<option value="${esc(v.id)}">V${v.number} · ${esc(v.label)}</option>`).join('')}</select></label>
      <label data-revision-file hidden>改稿材料<select name="responseFile"></select></label>
      <label data-revision-page hidden>PDF 页码<input type="number" name="responsePage" min="1" max="2000" value="1"></label>
      <p data-revision-view role="status"></p>
      <label>补交图纸（选填）<input type="file" name="supplement" accept=".skp,.pdf,.jpg,.jpeg,.png" multiple></label>`:
      `<label>我的判断<select name="decision">${Object.entries(decisions).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select></label>
      <label>附已共享的版本<select name="responseVersionId"><option value="">仅回应文字</option>${r.versions.filter(v=>v.id!==(c.versionId||r.version.id)).map(v=>`<option value="${esc(v.id)}">V${v.number} · ${esc(v.label)}</option>`).join('')}</select></label>
      <label data-response-option hidden>改后位置对应的方案<select name="responseOptionId"></select></label>`}
     <button class="btn primary" type="submit">提交回应，等待复核</button></form>`);
   const form=document.querySelector('#room-reply-form');
   if(r.kind==='final'){
     form.dataset.version=r.version.id;
     mountFinalReply(form,r);
     return;
   }
   const selector=form.elements.responseVersionId;
   if(selector&&c.anchor?.optionId)selector.onchange=async()=>{
     const value=selector.value,wrapper=form.querySelector('[data-response-option]');
     wrapper.hidden=true;form.elements.responseOptionId.replaceChildren();
     if(!value)return;
     try{
       const version=await readVersion(value,r);
       if(!form.isConnected||selector.value!==value)return;
       const options=version.snapshot.workflow?.options||[];
       form.elements.responseOptionId.add(new Option('仅打开改稿',''));
       for(const o of options){
         const row=new Option(o.title,o.id,false,o.id===c.anchor.optionId);
         form.elements.responseOptionId.add(row);
       }
       wrapper.hidden=!options.length;
     }catch(error){if(form.isConnected)toast(error.message)}
   };
 }
 function mountFinalReply(form,room){
   const {responseVersionId:version,responseFile:file,responsePage:page}=form.elements;
   const status=form.querySelector('[data-revision-view]');
   file.onchange=()=>{
     const material=form.responseFiles?.find(row=>row.id===file.value);
     page.closest('label').hidden=material?.type!=='pdf';page.disabled=material?.type!=='pdf';
     page.value='1';page.max=material?.pdfPageCount||2000;
     const view=material&&savedEvidence(room.id,version.value,material.id);
     status.textContent=view?'将附上此模型已记住的视角。':'';
   };
   version.onchange=async()=>{
     const id=version.value;
     form.responseFiles=[];file.replaceChildren(new Option('打开这一版',''));file.closest('label').hidden=true;file.onchange();
     if(!id)return;
     status.textContent='读取改稿材料…';
     try{
       const target=await readVersion(id,room);
       if(!form.isConnected||id!==version.value)return;
       form.responseFiles=target.snapshot.files;
       file.replaceChildren(new Option('打开这一版',''),...form.responseFiles.map(row=>new Option(row.name,row.id)));
       file.closest('label').hidden=!form.responseFiles.length;file.onchange();
     }catch(error){if(form.isConnected&&id===version.value)status.textContent=error.message}
   };
 }
 function dispose(){closePdf?.();closePdf=null;mountId++;viewer?.dispose();viewer=null;referenceViewer?.dispose();referenceViewer=null}
 const login=()=>`<a class="btn primary" href="/login?return_to=${encodeURIComponent('/'+location.hash)}" target="_top">登录后继续</a>`;
 async function refresh(id){const stamp=navigation;loading=true;error='';try{const next=location.hash.startsWith('#/final/')?await finalView(id,location.hash.split('/')[3]||'latest'):await api(roomUrl(id));if(stamp!==navigation)return;record=next;recordId=id;
 const parts=location.hash.split('/'),commentId=parts[5]?parts[6]:parts[4],linked=commentId&&next.room.comments.find(row=>row.id===commentId);
 if(linked&&next.room.kind==='final'){selected=linked.drawingPoint?.view||linked.source;pdfPage=linked.imagePoint?.page||1}
 if(next.room.kind==='final'&&location.hash==='#/room/'+id)location.replace('#/final/'+id)}catch(e){if(stamp===navigation){error=e.message;record=null}}finally{if(stamp===navigation){loading=false;render()}}}
 async function refreshList(append=false){
   if(listLoading)return;
   const stamp=navigation;listLoading=true;
   const params=new URLSearchParams({...listView,q:searchTerm});
   if(append&&listCursor)params.set('cursor',listCursor);
   try{
     const [result,incoming]=await Promise.all([api('/api/review-rooms?'+params),
       listView.view==='received'&&!append?api('/api/review-rooms/invitations'):null]);
     if(stamp===navigation){
       list=append?[...(list||[]),...result.rooms.filter(row=>!list?.some(item=>row.id===item.id))]:result.rooms;
       listCursor=result.nextCursor;listError='';
       if(incoming)pendingInvites=incoming.invitations;
     }
   }catch(e){if(stamp===navigation){list??=[];listError=e.message}}
   finally{if(stamp===navigation){listLoading=false;render()}}
 }
 const moreRooms=()=>listCursor?`<button class="btn secondary" data-action="room-more-list" ${listLoading?'disabled':''}>加载更多评阅</button>`:'';
 function searchRooms(){
   return `<form id="room-directory-search" class="room-search"><label>按作品名查找 <input name="query" value="${esc(searchTerm)}" maxlength="100"></label><button class="btn secondary" type="submit">查找</button></form>`;
 }
 function create(){const p=project();if(!p?.versions.length)return toast('先保存阶段快照，再创建评审室。');modal('邀请多方，评审一个明确的版本。','评审室只共享所选快照及其中的材料，不开放整个私人工作空间。',`<form id="room-create-form" data-project="${p.id}"><div class="form-field"><label>评审室名称</label><input name="title" required maxlength="100" value="${esc(p.name)} · 方案讨论"></div><div class="form-field"><label>共享版本</label><select name="versionId">${[...p.versions].reverse().map(v=>`<option value="${v.id}">V${v.number} · ${esc(v.label)}</option>`).join('')}</select></div><div class="callout">创建后可生成有期限的邀请链接。评审者邀请绑定邮箱；未被邀请的账号无法访问评审室。</div><div class="modal-actions"><button class="btn primary" type="submit">创建评审室</button></div></form>`)}
 async function createRoom(form){await save();const d=Object.fromEntries(new FormData(form)),r=await api('/api/review-rooms',{method:'POST',body:JSON.stringify({...d,projectId:form.dataset.project})});record=r;recordId=r.room.id;list=null;selected='report';closeModal();location.hash='#/room/'+r.room.id;render()}
 function page(final=false,tab='mine'){
 if(!['received','trash'].includes(tab))tab='mine';
 listView=final?{kind:'final',view:tab}:{kind:'concept',view:'all'};
 if(final){if(list===null&&!listLoading)queueMicrotask(refreshList);if(listError)return `<div class="work-empty">${esc(listError)} ${login()} <button data-action="room-refresh-list">刷新</button></div>`;return list===null?'<p class="work-empty">正在读取评审…</p>':finalList(list,tab,{search:searchRooms(),more:moreRooms(),invitations:pendingInvites,searchTerm})}if(list===null&&!listLoading)queueMicrotask(refreshList);return `<div class="page-heading"><div><h1>概念讨论</h1><p>围绕共享的作品版本提出问题、回应和复核。</p></div><button class="btn primary" data-action="room-create">创建评审室</button></div><div class="notice blue">评审权限来自项目所有者的邀请。评审者邀请绑定邮箱；只读访客无法评论。公开网站不会公开私人项目。</div>${listError?`<div class="empty">${esc(listError)}<br>${login()}</div>`:listLoading?'<div class="empty">正在读取评审室…</div>':`<div class="room-grid">${(list||[]).filter(r=>r.kind!=='final').map(r=>`<article class="panel"><span class="tag blue">${roles[r.role]}</span><h2>${esc(r.title)}</h2><p>${esc(r.course)} · V${r.versionNumber} · ${r.comments} 条讨论</p><p>${taskLabels(r.tasks)}${r.tasks?.unread?' · 未读 ' + r.tasks.unread:''}</p><p class="muted">${date(r.createdAt)}</p><a class="btn secondary" href="#/room/${r.id}">进入评审室 →</a></article>`).join('')||'<div class="empty">还没有评审室。项目所有者可从阶段版本创建；受邀评审者从邀请链接加入。</div>'}</div>`}${moreRooms()}<button class="btn text" data-action="room-refresh-list">刷新列表</button>`}
 function room(id){
   if(recordId!==id&&!loading){recordId=id;record=null;selected='report';discussionFilter='all';queueMicrotask(()=>refresh(id))}
   if(!record)return `<div class="empty">${error?esc(error):'正在读取共享版本…'}${error?'<br>'+login()+'<button class="btn secondary" data-action="room-refresh">重新读取</button>':''}</div>`;
   const r=viewing(),p=r.version.snapshot;
   if(r.kind==='final')return finalDesk(r,{selected,tab:finalTab,material,pdfPage,aiBusy:aiPending.has(aiKey(r)),comparison,loading:readingRevision});
   const report=`<h2>${esc(p.name)}</h2><p>${esc(p.description)}</p><p><b>目标：</b>${esc(p.goal||'待说明')}</p>
     ${workflowSections(p,{reviewer:r.role==='reviewer',fileUrl:id=>revisionBase(r)+'/files/'+id})}
     <h3>个人汇报</h3>${p.report.split(/\n\s*\n/).filter(Boolean).map((value,i)=>`<article class="room-paragraph"><small>第 ${i+1} 段</small>
       <p>${esc(value).replace(/\n/g,'<br>')}</p>${r.role==='reviewer'?`<button class="btn text" data-action="room-comment" data-id="report-${i+1}">围绕此段提问 →</button>`:''}</article>`).join('')}
     <h3>依据与改写理由</h3><p>${esc(p.reason)}</p><p>${esc(p.evidence)}</p>`;
   return conceptDesk(r,{selected,filter:discussionFilter,report,loading:readingRevision,
     canvas:selected==='concept-plan'?conceptDrawing(r,{optionId,mode,camera,anchor}):'',
     material:selected!=='report'&&selected!=='concept-plan'?material(forMaterial(),p.files.find(f=>f.id===selected)):'',
     invites:r.role==='owner'?invites(r):''});
 }
 function sourceLabel(r,id){return id.startsWith('option-')?'备选方案 · '+(r.version.snapshot.workflow?.options.find(o=>o.id===id.slice(7))?.title||'版本方案'):id.startsWith('workflow-')?'设计阶段 · '+(DESIGN_STAGES[Number(id.slice(9))-1]?.name||'未知'):id==='house-plan'?'户型设计器':id==='project'?'项目整体':id.startsWith('report-')?'汇报第 '+id.slice(7)+' 段':r.version.snapshot.files.find(f=>f.id===id)?.name||'版本材料'}
 function material(r,f){if(!f)return '<p>请选择版本材料。</p>';const base=revisionBase(r);return `<h3>${esc(f.name)}</h3><p class="muted">${esc(category(f))} · ${esc(f.versionLabel||'初始上传')}<br>${esc(f.purpose||'')}</p>${f.type==='skp'?f.conversion?.status==='ready'?'<div class="model-area room-model" id="room-model" data-file="'+esc(f.id)+'"><div class="model-loading">正在加载共享模型…</div></div><div class="row"><button class="btn secondary small" data-action="room-camera">轴测复位</button>'+(canMarkDrawing(r)?'<button class="btn secondary small" data-action="room-pin">在模型表面定位提问</button>':'')+'</div>':'<div class="empty">此快照未保存可用的模型转换结果。</div>':f.type==='pdf'?pdfSheet(r,f,pdfPage,base):`<div data-drawing-markup>${drawingRegionToggle(r)}<div class="room-image-stage"><img class="shared-image" id="room-image" data-file="${f.id}" alt="${esc(f.name)}${r.role==='reviewer'?'，点击图纸添加定位问题':''}" src="${base}/files/${f.id}">${r.comments.filter(c=>c.source===f.id&&c.imagePoint).map(drawingPin).join('')}</div>${r.role==='reviewer'?'<p class="muted">点击图纸上的具体位置提出问题，批注绑定此提交版本。</p>':''}</div>`}<div class="row"><a class="btn text" href="${base}/files/${f.id}" download>下载此版本原文件</a>${r.role==='reviewer'?`<button class="btn text" data-action="room-comment" data-id="${f.id}">围绕此材料提问</button>`:''}</div>`}
 function invites(r){return `<section class="panel invite-panel"><h2>共享与授权</h2><form id="room-invite-form"><div class="form-field"><label>邀请角色</label><select name="role"><option value="reviewer">评审者 · 可提问和复核</option><option value="viewer">只读访客</option></select></div><div class="form-field"><label>参与视角</label><select name="perspective"><option>教师</option>${r.kind==='final'?'':'<option>同伴</option><option>使用者</option>'}</select></div><div class="form-field"><label for="invite-mentor">从导师名单选择</label><select name="mentorId" id="invite-mentor"><option value="">使用邮箱邀请</option></select><a class="btn text" href="/account#mentor-settings" target="_blank" rel="noopener">管理导师名单</a></div><div class="form-field"><label>受邀账号邮箱</label><input type="email" name="email" maxlength="200" placeholder="未选导师时，评审者需填写邮箱"><small>邮箱须与受邀者登录账号一致。只读邀请若不填邮箱，持链接并登录的人都可加入。</small></div><div class="form-field"><label>有效期</label><select name="days"><option value="7">7 天</option><option value="1">1 天</option><option value="30">30 天</option></select></div><button class="btn primary small" type="submit">生成邀请链接</button></form><div class="invite-list">${r.invites.map(i=>`<article><b>${roles[i.role]}</b><p>${esc(i.mentorName||i.email||'持链接可加入')}<br>至 ${date(i.expiresAt)} · 已加入 ${i.acceptedCount||0} 人</p>${i.revoked?'<span class="tag gray">已撤销</span>':`<button class="btn text" data-action="room-revoke" data-id="${i.id}">撤销授权</button>`}</article>`).join('')}</div></section>`}
 async function mutate(action,data){
   const original=record, stamp=navigation;
   if(original.room.kind==='final'&&action!=='versions'){
     if(data.versionId&&data.versionId!==original.room.version.id)throw Error('评阅版本已切换，请重新打开操作窗口。');
     data={...data,versionId:original.room.version.id};
   }
   const result=await api(roomUrl(original.room.id)+'/'+action,{method:'POST',headers:{'If-Match':original.etag},body:JSON.stringify(data)});
   if(stamp===navigation&&record?.room.version.id===original.room.version.id){
     record={room:{...result.room,aiReview:result.room.version.id===record.room.version.id?record.room.aiReview:null},etag:result.etag};list=null;
   }
   return result;
 }
 function comment(source,point,imagePoint=null,planAnchor=null,drawingPoint=null){if(!['reviewer','peer'].includes(record?.room.role))return;modal('留下一个有依据的问题',esc(source==='drawing'?(drawingPoint?.view==='axon'?'体块':'平面'):sourceLabel(viewing(),source))+(point?' · 已绑定模型位置与视角':imagePoint?' · 已绑定图纸位置':''),`<form id="room-comment-form" data-source="${source}"><div class="form-field"><label>讨论类型</label><select name="kind"><option>问题</option><option>批注</option><option>修改任务</option></select></div>${record.room.kind==='final'?'<div class="form-field"><label>处理方式<select name="expectation"><option value="required">需回应</option><option value="suggestion">建议</option></select></label></div>':''}<div class="form-field"><label>问题或意见</label><textarea name="text" required maxlength="4000"></textarea></div><div class="form-field"><label>建议补充的材料或后续任务</label><textarea name="task" maxlength="1000"></textarea></div><div class="modal-actions"><button class="btn primary" type="submit">发布到评审室</button></div></form>`);document.querySelector('#room-comment-form')._point=point||null;const form=document.querySelector('#room-comment-form');
 form._imagePoint=imagePoint;form._drawingPoint=drawingPoint;form._anchor=planAnchor;form._versionId=viewing().version.id}
 async function setRoomTrash(id,trashed){
   const {etag:version}=await finalView(id,'latest');
   await api(roomUrl(id)+'/trash',{method:'POST',headers:{'If-Match':version},body:JSON.stringify({trashed})});
   closeModal();list=null;
   await refreshList();
   toast(trashed?'作品已移到回收站。':'作品已恢复。');
 }
 async function submit(form){const d=Object.fromEntries(new FormData(form));
 if(['room-house-ai-form','room-house-import-form','room-house-trace-form','room-house-publish-form'].includes(form.id)){
   const snapshot=record,r=snapshot?.room,stamp=navigation;
   if(!r||r.version.id!==form.dataset.version)throw Error('评阅版本已切换，请重新打开。');
   const same=()=>stamp===navigation&&record?.room.id===r.id&&record.room.version.id===r.version.id;
   try{
     if(form.id==='room-house-publish-form'){
       await api(houseEndpoint(r),{method:'POST',body:JSON.stringify({draftId:d.draftId})});
       if(!same())return;
       closeModal();
       await selectFinalVersion(r.version.id,true);
       if(!same())return;
       selected='house-plan';comparison=null;render();toast('已挂载到当前提交版本。');
     }else{
       let draft;
       if(form.id==='room-house-trace-form'){
         const {spec,drawing}=form.drawingResult();
         ({draft}=await api(houseEndpoint(r)+'/draft',{method:'POST',body:JSON.stringify({spec,drawing})}));
       }else draft=await houseDraftFromForm(form,r,snapshot.etag,api);
       if(draft&&same()&&form.isConnected)modal('核对户型设计器',esc(draft.name)+' · V'+r.version.number,draftHouseMarkup(r,draft),true);
     }
   }catch(error){
     const output=form.querySelector('output');
     if(output)output.textContent=error.message;
     throw error;
   }
   return;
 }
 if(form.id==='room-ai-selection-form'){
   const current=record,room=current.room;
   form.querySelector('output').textContent='正在读取所选图页…';
   const pdfSelections=await chosenReviewSources(form,room);
   if(!form.isConnected||current!==record)return;
   const selection=new FormData(form).getAll('view');
   const views=rememberedAiViews(room).filter(view=>selection.includes(view.fileId)).slice(0,3);
   closeModal();await runFinalAi(current,{pdfSelections,views});return;
 }
 if(form.id==='room-final-trash-form')return setRoomTrash(form.dataset.id,true);
 if(form.id==='room-directory-search'){
   searchTerm=d.query.trim();listCursor=null;await refreshList();return;
 }
 if(form.id==='room-final-revision-form'){
   const room=record.room,stamp=navigation;
   try{
     const data=await finalRevisionData(form,api);
     if(stamp!==navigation||record?.room.version.id!==room.version.id)throw Error('评阅版本已切换，请重新打开修订窗口。');
     await mutate('versions',data);
     form.resume?.finish();
     if(stamp!==navigation)return;
     selected='report';pdfPage=1;comparison=null;finalTab='teacher';closeModal();render();toast('修订版已提交。');
   }catch(error){form.querySelector('output').textContent=error.message;throw error}
   return;
 }
 if(['room-share-revision-form','room-capture-revision-form'].includes(form.id))return shareRevision(form,d);
 if(form.id==='room-verdict-form'){const rubric=reviewCriteria.map(([id])=>({id,note:d['rubric-'+id]||'',score:d['score-'+id]===''||d['score-'+id]===undefined?null:Number(d['score-'+id])}));
 await mutate('verdict',{decision:d.decision,text:d.text,versionId:form.dataset.version,rubric,requestId:form._requestId||=crypto.randomUUID()});closeModal();render();return}if(form.id==='room-create-form')return createRoom(form);if(form.id==='room-invite-form'){const result=await mutate('invites',d);render();modal('邀请链接已生成','请将链接分享给受邀者。撤销或到期后，已加入的账号也将失去访问权限。',`<div class="form-field"><label>邀请链接</label><input readonly id="room-invite-url" value="${esc(result.inviteUrl)}"></div><div class="modal-actions"><button class="btn primary" data-action="room-copy">复制链接</button></div>`);return}if(form.id==='room-comment-form')await mutate('comments',{...d,...(d.expectation==='suggestion'?{requiresReply:false}:{}),source:form.dataset.source,point:form._point,imagePoint:form._imagePoint,drawingPoint:form._drawingPoint,
   requestId:form._requestId||=crypto.randomUUID(),versionId:form._versionId,anchor:form._anchor});else if(form.id==='room-reply-form'){
   const r=record.room;
   const input=form.elements.supplement;
   const files=input?.files.length?await uploadFinalFiles([...input.files],api,()=>{},form.uploadCache||=new Map()):[];
   if(record?.room.id!==r.id||r.kind==='final'&&record.room.version.id!==form.dataset.version)throw Error('评阅版本已切换，请重新打开回应窗口。');
   const payload={text:d.text,commentId:form.dataset.id,files,...(r.kind==='final'?{versionId:form.dataset.version,requestId:form._requestId||=crypto.randomUUID()}:{})};
   if(r.kind==='final'){
     payload.decision=d.decision;
     if(d.responseVersionId){
       payload.responseVersionId=d.responseVersionId;
       if(d.responseFile){
         const material=form.responseFiles?.find(row=>row.id===d.responseFile);
         const view=replyViews.get(viewKey(r.id,d.responseVersionId,d.responseFile));
         payload.responseMaterial={fileId:d.responseFile,...(material?.type==='pdf'&&d.responsePage?{page:Number(d.responsePage)}:{}),...view};
       }
     }
   }else{
     const c=r.comments.find(c=>c.id===form.dataset.id);
     if(!c)throw Error('该问题已不可用，请刷新讨论。');
     Object.assign(payload,{decision:d.decision,requestId:form._requestId||=crypto.randomUUID()});
     if(d.responseVersionId){
       const [original,revision]=await Promise.all([readVersion(c.versionId||r.version.id,r),readVersion(d.responseVersionId,r)]);
       payload.responseVersionId=revision.id;
       payload.responseAnchor=alignReply(c.anchor,original,revision,form.elements.responseOptionId.options.length?d.responseOptionId:undefined);
     }
     if(record?.room.id!==r.id)throw Error('讨论室已切换，请重新打开回应窗口。');
   }
   await mutate('reply',payload);
 }else return;closeModal();render();toast('评审记录已保存。')}
 function requiredReviewComments(room){
   const rows=room.comments.filter(c=>c.canResolve&&c.requiresReply!==false&&c.status!=='已完成');
   return rows.length?`<details><summary>本轮待处理意见（${rows.length} 条）</summary><ul>${rows.map(c=>`<li>${esc(c.text)}</li>`).join('')}</ul></details>`:'';
 }
 function rememberedAiViews(room){
   return room.version.snapshot.files.map(file=>savedEvidence(room.id,room.version.id,file.id)).filter(Boolean);
 }
 async function runFinalAi(original,{views=[],pdfSelections}={}){
   const r=original.room,pending=aiKey(r);
   if(aiPending.has(pending))return;
   aiPending.add(pending);render();
   const scope=JSON.stringify([pdfSelections?.map(row=>[row.fileId,...row.pages.map(page=>page.page)]),views.map(row=>[row.fileId,row.camera])]);
   const key='final-ai-'+pending+'-'+scope;
   const forget=()=>{
     aiRequests.delete(key);
     try{sessionStorage.removeItem(key)}catch{/* The active tab still tracks the request. */}
   };
   try{
     let requestId=aiRequests.get(key);
     try{requestId??=sessionStorage.getItem(key)}catch{/* Storage can be disabled. */}
     requestId??=crypto.randomUUID();
     aiRequests.set(key,requestId);
     try{sessionStorage.setItem(key,requestId)}catch{/* The active tab still tracks the request. */}
     const {run}=await api('/api/ai/generate',{method:'POST',headers:{'If-Match':original.etag},body:JSON.stringify({
       kind:'review',projectId:'final-'+r.id,finalRoomId:r.id,submissionVersionId:r.version.id,requestId,views,pdfSelections,classroom:r.classroom
     })});
     if(run.status==='failed'){forget();throw Error(run.error||'生成失败，请重试。')}
     if(run.status==='running')toast('任务仍在处理，稍后可刷新查看。');
     if(run.status==='succeeded')forget();
   }catch(error){if(error.status)forget();throw error}
   finally{aiPending.delete(pending);if(record?.room.id===r.id&&record.room.version.id===r.version.id&&!readingRevision)await selectFinalVersion(r.version.id,true)}
 }
 async function action(a,b){
 if(a==='room-accept-invitation'){
   b.disabled=true;
   try{
     const result=await api(roomUrl(b.dataset.room)+'/accept-invitation',{method:'POST',body:JSON.stringify({inviteId:b.dataset.id})});
     location.hash='#/final/'+result.roomId;
   }finally{b.disabled=false}
 }
 else if(a==='room-more-list')await refreshList(true);
 else if(a==='room-final-trash'){
   const row=list?.find(item=>item.id===b.dataset.id&&item.role==='owner');
   if(!row)return;
   modal('将作品移到回收站？',esc(row.title)+' · 受邀老师暂时无法打开。恢复后，有效邀请将再次可用。',`<form id="room-final-trash-form" data-id="${esc(row.id)}"><div class="modal-actions"><button class="btn primary" type="submit">移到回收站</button></div></form>`);
 }
 else if(a==='room-final-restore')await setRoomTrash(b.dataset.id,false);
 else if(a==='room-final-quick-export'){
   b.disabled=true;
   try{
     const {room}=await finalView(b.dataset.id,'latest');
     await downloadFinalReport(room);
     toast('已导出最新版评阅档案，可打印为 PDF。');
   }finally{b.disabled=false}
 }
 else if(a==='room-final-convert'){
   const room=record.room,file=room.version.snapshot.files.find(f=>f.id===b.dataset.id);if(!file)return;
   b.disabled=true;const status=document.querySelector('#final-conversion-status');
   const conversion=createConversions({api,update(id,state){if(status)status.textContent=MODEL_STATUS[state.status]||state.status},onReady(){}});
   try{await conversion.start(file);if(record?.room.id===room.id&&record.room.version.id===room.version.id){await mutate('refresh-model',{fileId:file.id,versionId:room.version.id});render()}}finally{b.disabled=false}
 }
 else if(a==='room-final-tab'){finalTab=b.dataset.id;render()}
 else if(a==='room-final-version')await selectFinalVersion(b.dataset.id);
 else if(a==='room-final-revise'){
   const r=record.room;
   modal('提交修订版','基于 V'+r.version.number+'，选好新一版评阅的完整材料。',finalRevisionFields(r));
   const form=document.querySelector('#room-final-revision-form');
   mountFinalImport(form,projects,captureForSubmission);
   mountUploadResume(form,account(),r.id+'/'+r.version.id);
 }
 else if(a==='room-compare-drawings'){
   const r=record.room;
   if(r.version.snapshot.drawing){
     modal('对照两版方案','请选择要对照的提交版本。',finalDrawingComparisonFields(r.versions,r.version.id),true);
     await mountFinalDrawingComparison(document.querySelector('[data-course-shape-comparison]'),r,id=>readVersion(id,r));
     return;
   }
   modal('对照两版图纸','配对图纸页后，可同步查看两版。',drawingCompareFields(r),true);
   mountDrawingCompare(document.querySelector('#review-drawing-compare'),r,id=>readVersion(id,r),selected,pdfPage);
 }
 else if(a==='room-final-compare'){
   if(comparison){comparison=null;render();return}
   const room=record.room,version=room.version;
   const previousId=room.versions.filter(row=>row.number<version.number).at(-1)?.id;
   if(!previousId)return;
   const previous=(await finalView(room.id,previousId)).room;
   if(record?.room.id!==room.id||record.room.version.id!==version.id||!b.isConnected)return;
   const models=previous.version.snapshot.files.filter(f=>f.type==='skp'&&f.conversion?.status==='ready');
   const file=models.find(f=>f.id===b.dataset.id)||models[0];
   if(!file){toast('上一版暂无已转换的模型。');return}
   const point=previous.comments.findLast(c=>c.source===file.id&&c.point)?.point;
   comparison={number:previous.version.number,file,base:revisionBase(previous),camera:point?.camera};render();
 }
 else if(a==='room-final-invite'){modal('邀请老师评阅',esc(record.room.title),invites(record.room));mountMentorPicker(document.querySelector('#room-invite-form'),api)}
 else if(a==='room-final-verdict'){const r=record.room;modal('发布教师总评',esc(r.title)+' · V'+r.version.number,`<form id="room-verdict-form" data-version="${esc(r.version.id)}" class="submission-fields"><label>审查结论<select name="decision"><option>已评阅</option><option>需补充</option><option>需修改</option></select></label><label>教师评语<textarea name="text" required rows="5" maxlength="4000"></textarea></label>
   ${requiredReviewComments(r)}
   <details ${r.course?.rubric?'open':''}><summary>建筑设计量规（选填）</summary>
     ${reviewCriteria.map(([id,label])=>`<fieldset class="review-rubric"><legend>${label}</legend>
         <label>反馈<textarea name="rubric-${id}" maxlength="1200" rows="2"></textarea></label>
         <label>评分（0 至 5）<input type="number" name="score-${id}" min="0" max="5" step="1"></label>
       </fieldset>`).join('')}
   </details><button class="btn primary" type="submit">发布总评</button></form>`)}
 else if(a==='room-house-trace-assist'){
   const current=record,r=current?.room,form=b.closest('form');
   if(!r||r.role!=='owner'||!form?.drawingResult||r.version.id!==form.dataset.version||!form.reportValidity())return;
   const {spec,drawing,labels}=form.drawingResult();
   const output=form.querySelector('output'),submit=form.querySelector('button[type=submit]');
   const input={fileId:drawing.fileId,page:drawing.page,crop:drawing.crop,reference:'',provider:'deepseek-pro',
      trace:{spec,labels,scaleEstimated:drawing.scaleEstimated}};
   const scope=JSON.stringify(input);
   if(form.assistScope!==scope){form.assistScope=scope;form.assistRequest=crypto.randomUUID();}
   b.disabled=true;submit.disabled=true;output.textContent='DeepSeek Pro 正在核对图纸标注…';
   try{
     const {run}=await api('/api/ai/generate',{method:'POST',headers:{'If-Match':current.etag},body:JSON.stringify({
       requestId:form.assistRequest,kind:'house-plan',projectId:'final-'+r.id,finalRoomId:r.id,
       submissionVersionId:r.version.id,houseSource:input
     })});
     if(run.status==='running'){output.textContent='仍在核对，稍后可再次检查。';return;}
     if(run.status!=='succeeded')throw Error(run.error||'核对未完成，请重试。');
     if(record===current&&form.isConnected){
       const draft=aiHouseDraftSummary(run);
       modal('核对户型设计器',esc(draft.name)+' · V'+r.version.number,draftHouseMarkup(r,draft),true);
     }
   }catch(error){if(form.isConnected)output.textContent=error.message;if(error.status)form.assistScope='';throw error;}
   finally{b.disabled=false;submit.disabled=false;}
 }
 else if(a==='room-house-crop'||a==='room-house-trace'||a==='room-house-pipeline'){
   const current=record,r=current?.room,form=b.closest('form');
   if(!r||r.role!=='owner'||!form||r.version.id!==form.dataset.version||!form.reportValidity())return;
   const file=r.version.snapshot.files.find(row=>row.id===form.elements.fileId.value);
   if(!file)return;
   const page=file.type==='pdf'?form.elements.page.valueAsNumber:1;
   const url=reviewEndpoint(r.id)+'/versions/'+r.version.id+'/files/'+file.id;
   const output=form.querySelector('output');
   const controls=[...form.elements].filter(control=>!control.disabled);
   const progress=text=>output.textContent=text;
   const reference=form.elements.reference.value.trim();
   const crop=currentHouseCrop(form,file,page);
   const pipeline=a==='room-house-pipeline'?input=>runDrawingPipeline({form,room:r,etag:current.etag,
     file,page,reference,api,progress,crop,...input}):null;
   for(const control of controls)control.disabled=true;
   try{
     if(a==='room-house-crop'){
       progress('正在打开原图…');
       const {canvas}=await readHouseDrawingCanvas({file,page,url});
       if(record===current&&form.isConnected){mountHouseCrop(form,file,page,canvas);progress('');}
       return;
     }
     const trace=await readDrawingSource({file,page,url,endpoint:houseEndpoint(r),api,progress,pipeline,crop});
     if(trace&&record===current&&form.isConnected){
       trace.assist=trace.method!=='pipeline'&&form.dataset.traceAssist==='true';
       trace.furnitureEnabled=form.dataset.furnitureEnabled==='true';
       modal('核对图纸',esc(file.name)+(file.type==='pdf'?' · 第 '+page+' 页':'')+(crop?' · 框选区域':''),drawingEditorMarkup(r,trace),true);
       const editor=document.querySelector('#room-house-trace-form');
       let pageImage;
       const loadFurniture=async requestId=>{
         if(record!==current||!editor.isConnected)return null;
         pageImage??=trace.furnitureImage();
         const {run}=await api('/api/ai/generate',{method:'POST',headers:{'If-Match':current.etag},body:JSON.stringify({
           requestId,kind:'house-plan',projectId:'final-'+r.id,finalRoomId:r.id,submissionVersionId:r.version.id,
           houseSource:{fileId:file.id,page,crop,reference,provider:'drawing-furniture',pageImage,
             canvas:{width:trace.width,height:trace.height}}
         })});
         return record===current&&editor.isConnected?run:null;
       };
       mountDrawingEditor(editor,r,trace,loadFurniture);
     }
   }catch(error){if(form.isConnected)output.textContent=error.message;throw error;}
   finally{for(const control of controls)control.disabled=false;}
 }
 else if(a==='room-house-setup'){
   const current=record,r=current?.room;
   if(!r||r.role!=='owner'||r.trashedAt)return;
   b.disabled=true;
   try{
     const status=await api('/api/ai/status');
     if(record===current){
       modal('制作户型设计器','V'+r.version.number+' · 预览确认后共享给本版评阅者。',houseSetupFields(r,selected,pdfPage,status),true);
       const form=document.querySelector('#room-house-ai-form');
       if(form)watchHouseCropSource(form);
     }
   }finally{b.disabled=false}
 }
 else if(a==='room-ai-select'){
   const r=record.room;
   modal('选择点评材料',esc(r.title),aiSelectionFields(r,rememberedAiViews(r)));
 }
 else if(a==='room-final-ai'){
   const r=record.room,fileId=document.querySelector('#room-model')?.dataset.file;
   const resultId=r.version.snapshot.files.find(f=>f.id===fileId)?.conversion?.resultId;
   const views=viewer&&resultId?viewer.captureViews().map(v=>({...v,fileId,resultId})):[];
   await runFinalAi(record,{views});
 }
 else if(a==='room-final-ai-source'){
   const r=record.room,row=r.aiReview?.comments[Number(b.dataset.index)];
   if(!row?.fileId)return;
   selected=row.fileId;pdfPage=row.page||1;comparison=null;render();
   const el=document.querySelector('#room-model');
   if(el&&row.camera&&r.version.snapshot.files.find(f=>f.id===row.fileId)?.conversion?.resultId===row.resultId)el._restoreCamera=row.camera;
   document.querySelector('#room-model,#room-image,[data-pdf-sheet]')?.scrollIntoView({block:'center'});
 }
 else if(a==='room-share-revision')shareForm()
 else if(a==='room-concept-mode'){mode=b.dataset.value;anchor=null;render()}
 else if(a==='room-concept-turn'){const yaw=camera.yaw+Number(b.dataset.value)*Math.PI/6;camera.yaw=Math.atan2(Math.sin(yaw),Math.cos(yaw));anchor=null;render()}
 else if(a==='room-read-tasks'){
   const r=record.room,result=await api(roomUrl(r.id)+'/read-tasks',{method:'POST',body:JSON.stringify({eventIds:r.tasks.map(task=>task.id)})});
   if(record?.room.id===r.id){record.room.taskSummary=result.taskSummary;list=null;render()}
 }
 else if(a==='room-remember-view'){
   const r=record.room;
   const file=r.version.snapshot.files.find(row=>row.id===b.dataset.id);
   if(!file?.conversion?.resultId||!viewer)return toast('请等待模型加载完成。');
   const key=viewKey(r.id,r.version.id,file.id),{camera,thumbnail}=viewer.snapshot();
   replyViews.set(key,{resultId:file.conversion.resultId,camera});
   const evidence={fileId:file.id,resultId:file.conversion.resultId,camera,dataUrl:thumbnail,label:file.name+' · 已记住视角'};
   aiViews.set(key,evidence);
   if(account())try{sessionStorage.setItem(storedKey(r.id,r.version.id,file.id),JSON.stringify(evidence))}catch{}
   toast('已记住此版视角。回应原意见时选择这份模型即可附上。');
 }
 else if(a==='room-final-locate-reply'){
   const reply=record.room.comments.find(c=>c.id===b.dataset.id)?.replies.find(row=>row.id===b.dataset.reply);
   if(!reply?.responseVersionId)return;
   await selectFinalVersion(reply.responseVersionId);
   const ref=reply.responseMaterial;
   if(ref&&record?.room.version.id===reply.responseVersionId){
     selected=ref.fileId;pdfPage=ref.page||1;render();
     const el=document.querySelector('#room-model');
     if(el&&ref.camera)el._restoreCamera=ref.camera;
   }
 }
 else if(a==='room-locate-reply'){
   const reply=record.room.comments.find(c=>c.id===b.dataset.id)?.replies.find(reply=>reply.id===b.dataset.reply);
   if(reply?.responseVersionId)await selectVersion(reply.responseVersionId,()=>showAnchor(reply.responseAnchor));
 }
 else if(a==='room-export'){
   b.disabled=true;
   try{
     const r=viewing();
     if(r.kind==='final')await downloadFinalReport(r,viewer?{fileId:document.querySelector('#room-model')?.dataset.file,thumbnail:viewer.snapshot().thumbnail}:null);
     else await downloadRoomReport(r);
     toast('已导出所选版本的评阅档案，可打印为 PDF。');
   }finally{b.disabled=false}
 }
 else if(a==='room-refresh'){
   if(record?.room.kind==='final')await selectFinalVersion(record.room.version.id,true);else await refresh(recordId);
 }
 else if(a==='room-review-filter'){discussionFilter=b.dataset.value;render()}else if(a==='room-create')create();else if(a==='room-refresh-list'){list=null;await refreshList()}else if(a==='room-material'){selected=b.dataset.id;pdfPage=1;comparison=null;if(selected==='concept-plan')clearDrawing();render()}else if(a==='room-comment')comment(b.dataset.id);else if(a==='room-reply')replyForm(b.dataset.id);else if(a==='room-resolve'){await mutate('resolve',{commentId:b.dataset.id,status:b.dataset.status,requestId:b.dataset.requestId||=crypto.randomUUID()});render()}else if(a==='room-revoke'){await mutate('revoke',{inviteId:b.dataset.id});render();toast('此邀请及通过它加入的授权已撤销。')}else if(a==='room-copy'){const el=document.querySelector('#room-invite-url');try{await navigator.clipboard.writeText(el.value);toast('邀请链接已复制。')}catch{el.select();toast('请复制已选中的链接。')}}else if(a==='room-pin'){if(!viewer)return toast('请等待共享模型加载完成。');viewer.annotate();toast('点击模型表面选择问题位置。')}else if(a==='room-camera')viewer?.setView('轴测');else if(a==='room-locate'){
   const c=record.room.comments.find(c=>c.id===b.dataset.id);
   if(!c)return;
   const pick=()=>{
     pdfPage=c.imagePoint?.page||1;
     selected=c.source==='project'||['report-','workflow-','option-'].some(prefix=>c.source.startsWith(prefix))?'report':c.source;
     if(c.drawingPoint)selected=c.drawingPoint.view;
     showAnchor(c.anchor);
   };
   if(record.room.kind==='final'){comparison=null;pick();render()}
   else await selectVersion(c.versionId||record.room.version.id,pick);
   if(c.point){const el=document.querySelector('#room-model');if(el)el._restoreCamera=c.point.camera}
   else if(c.drawingPoint){document.querySelector('[data-frozen-drawing]')?.scrollIntoView({block:'center'});}
   else if(c.imagePoint){document.querySelector('#room-image,[data-pdf-sheet]')?.scrollIntoView({block:'center'})}
   else if(c.source==='house-plan'){document.querySelector('[data-review-house]')?.scrollIntoView({block:'start'})}
   else if(selected==='report'){
     if(c.source.startsWith('option-')||c.source.startsWith('workflow-'))document.getElementById(c.source)?.scrollIntoView({block:'center'});
     else if(c.source.startsWith('report-'))document.querySelectorAll('.room-paragraph')[Number(c.source.slice(7))-1]?.scrollIntoView({block:'center'});
   }
 }}

 async function mount(){
 mountMentorPicker(document.querySelector('#room-invite-form'),api);
 document.querySelector('#room-final-version')?.addEventListener('change',event=>selectFinalVersion(event.target.value).catch(error=>toast(error.message)));
 document.querySelector('#room-concept-version')?.addEventListener('change',event=>selectVersion(event.target.value).catch(error=>toast(error.message)));
 document.querySelector('#room-concept-option')?.addEventListener('change',event=>{optionId=event.target.value;anchor=null;render()});
 const canvas=document.querySelector('[data-room-concept-canvas]');
 if(canvas&&record?.room.role==='reviewer')canvas.querySelector('svg').addEventListener('click',event=>{
   const next=pointOnConceptDrawing(event,canvas,viewing(),mode,camera);
   if(next)comment('option-'+next.optionId,null,null,next);
 });
 const r=forMaterial();
 if(!r)return;
 const drawing=document.querySelector('[data-frozen-drawing]');
 if(drawing&&canMarkDrawing(r))drawing.querySelector('svg').onclick=event=>{
   if(event.target.closest('[data-action]'))return;
   const svg=event.currentTarget,box=svg.viewBox.baseVal;
   const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());
   const x=(p.x-box.x)/box.width,y=(p.y-box.y)/box.height;
   if(x>=0&&x<=1&&y>=0&&y<=1)comment('drawing',null,null,null,{view:drawing.dataset.frozenDrawing,x,y});
 };
 const sheet=document.querySelector('[data-pdf-sheet]');
 if(sheet)closePdf=mountPdfSheet(sheet,r,comment,page=>pdfPage=page,revisionBase(r));
 const image=document.querySelector('#room-image');
 if(image&&canMarkDrawing(r))mountDrawingMarks(image,image.closest('[data-drawing-markup]'),mark=>comment(image.dataset.file,null,mark));
 const el=document.querySelector('#room-model'),reference=document.querySelector('#final-reference-model'),compared=comparison;
 if(!el)return;
 const mount=++mountId,active=node=>mount===mountId&&node.isConnected;
 const feedback=node=>node.querySelector('.model-loading');
 try{
   const mod=await import('./model-viewer.js');
   if(!active(el))return;
   if(reference&&compared)void mod.createModelViewer(reference,compared.base+'/models/'+compared.file.id,[],()=>{},()=>{}).then(result=>{
     if(!active(reference)){result.dispose();return}
     referenceViewer=result;feedback(reference)?.remove();
     if(compared.camera)result.restore(compared.camera);
   }).catch(error=>{if(active(reference))feedback(reference).textContent='旧版模型读取失败。'+error.message});
   const fileId=el.dataset.file||selected,file=r.version.snapshot.files.find(f=>f.id===fileId);
   const pins=r.comments.filter(c=>c.source===fileId&&c.point&&(!c.point.resultId||c.point.resultId===file?.conversion?.resultId))
     .map(c=>({id:c.id,text:c.text,position:c.point.position}));
   const result=await mod.createModelViewer(el,revisionBase(r)+'/models/'+fileId,pins,point=>{
     if(r.kind==='final'){
       point.resultId=file.conversion.resultId;
       const {thumbnail}=viewer.snapshot(320,.55);
       if(thumbnail.length<37000)point.thumbnail=thumbnail;
     }
     comment(fileId,point);
   },id=>{const c=r.comments.find(c=>c.id===id);viewer?.restore(c.point.camera);toast(c.text)});
   if(!active(el)){result.dispose();return}
   viewer=result;feedback(el)?.remove();
   const linked=r.comments.find(row=>row.id===location.hash.split('/')[4]&&row.source===fileId);
   if(el._restoreCamera||linked?.point?.camera)viewer.restore(el._restoreCamera||linked.point.camera);
 }catch(error){if(active(el))feedback(el).textContent='模型视图暂不可用。'+error.message}
 }
 let accepting=null;function invite(token){if(accepting!==token){accepting=token;error='';queueMicrotask(async()=>{try{const r=await api('/api/review-rooms/accept',{method:'POST',body:JSON.stringify({token})});list=null;recordId=null;location.hash=(r.kind==='final'?'#/final/':'#/room/')+r.roomId}catch(e){error=e.message;render()}})}return `<div class="empty"><h2>加入版本评审</h2><p>${esc(error||'正在验证邀请与登录账号…')}</p>${error?login():''}</div>`}
 return {onNavigate(){navigation++;revisionRequest++;readingRevision=false;activeRevision=null;comparison=null;clearDrawing();loading=false;listLoading=false;listError='';pdfPage=1;record=null;recordId=null;list=null;listCursor=null;searchTerm='';pendingInvites=[];finalTab='teacher';error='';dispose()},page,room,invite,create,submit,action,mount,dispose};
}
