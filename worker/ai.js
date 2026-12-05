import {requirementAreas} from '../shared/program-requirements.js';
import {HOUSE_FLASH_READ,HOUSE_PRO_BUILD,FLASH_DRAWING,PRO_DRAWING,drawingPipelineProviders,drawingCanvasSize,matchesDrawingRun} from './house-pipeline.js';
import {HOUSE_KIND,HOUSE_TRACE_KIND,HOUSE_FURNITURE,FURNITURE_DRAWING,houseSource,publishedHouse,reviewedTraceInput} from './house-plans.js';
import {previewConceptOption} from './concept-skill.js';
import {previewTraceOption,studyEvidence} from './studio-skill-tools.js';
import {AUDIT_SKILL,COMPARE_SKILL,CONCEPT_SKILL,STUDIO_SKILL_LABELS,TRACE_SKILL} from '../shared/studio-skills.js';
import {assistantFacts} from '../shared/studio-actions.js';
import {previewStudioActions} from '../shared/studio-preview.js';
import {validateWorkflow} from './workflow-validation.js';
import {emptyWorkflow,workflowFingerprint,workflowStageText,DESIGN_STAGES,DESIGN_PERSPECTIVES} from '../shared/design-workflow.js';
import {reserveSite,chargeSite,releaseSite} from './site-ai-quota.js';
import {aiStatus,resolvedAiConfig,connectionApi,houseVisionConfig} from './ai-connection.js';
import {aiConfig,allowed,callProvider,AiError} from './ai-provider.js';
import {modelSnapshot} from './models.js';
import {finalVersion,finalReviewIndex,reviewImageBytes} from './final-submissions.js';
import {classroomGrant} from './classrooms.js';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
const id=s=>typeof s==='string'&&/^[a-zA-Z0-9-]{1,80}$/.test(s);
const now=()=>new Date().toISOString();
export async function hash(value){const bytes=typeof value==='string'?new TextEncoder().encode(value):value;return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('')}
async function read(bucket,key){const r=await bucket.get(key);return r?{value:await r.json(),etag:r.etag}:null}
async function cas(bucket,key,old,value){return bucket.put(key,JSON.stringify(value),{onlyIf:old?{etagMatches:old.etag}:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/json'}})}
function core(p,course){return {...(p.workflow?{workflow:workflowFingerprint(p.workflow)}:{}),project:{id:p.id,name:p.name,description:p.description,goal:p.goal,users:p.users,report:p.report,reason:p.reason,evidence:p.evidence,reflection:p.reflection,files:p.files.map(f=>({id:f.id,name:f.name,type:f.type,category:f.category||'',purpose:f.purpose||'',versionLabel:f.versionLabel||'',...(f.extractedText?{extractedText:f.extractedText}:{} )}))},course}}
export async function fingerprint(p,course){return hash(JSON.stringify(core(p,course)))}
const clip=(s,max)=>String(s||'').slice(0,max);
function textSources(p,course){const result=[{id:'brief',label:'项目背景与目标',text:[p.name,p.description,p.goal,p.users].filter(Boolean).join('\n')},{id:'course',label:'课程任务与教师关注点',text:[course.name,course.brief,course.focus].join('\n')},{id:'reason',label:'学生改写理由与材料依据',text:[p.reason,p.evidence,p.reflection].filter(Boolean).join('\n')}];p.report.split(/\n\s*\n/).filter(Boolean).forEach((text,i)=>result.push({id:'report-'+(i+1),label:'个人汇报第 '+(i+1)+' 段',text}));if(p.workflow)for(const stage of DESIGN_STAGES)result.push({id:'workflow-'+stage.id,label:'设计阶段 '+stage.id+' · '+stage.name,text:workflowStageText(p,stage.id)});return result.filter(s=>s.text.trim())}
function base64(bytes){let s='';for(let n=0;n<bytes.length;n+=16384)s+=String.fromCharCode(...bytes.subarray(n,n+16384));return btoa(s)}
function imageBytes(dataUrl){const match=typeof dataUrl==='string'&&dataUrl.match(/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/);if(!match||match[2].length>850000)throw new AiError('模型视图格式无效或过大。',400,'bad_view');const raw=Uint8Array.from(atob(match[2]),x=>x.charCodeAt(0));if(match[1]==='png'?!(raw[0]===137&&raw[1]===80&&raw[2]===78&&raw[3]===71):!(raw[0]===255&&raw[1]===216))throw new AiError('模型视图内容与格式不一致。',400,'bad_view');return raw}
async function contextFor(p,course,data,bucket,prefix,config,readBody,finalRoom=false){const size=JSON.stringify(core(p,course)).length;if(size>60000)throw new AiError('本次文字材料超过 6 万字符，请精简汇报后再生成。',413,'context_limit');const sources=textSources(p,course);const attachments=[];const views=[];let bytesTotal=0;const selected=data.fileIds||[];if(!Array.isArray(selected)||selected.length>3||new Set(selected).size!==selected.length)throw new AiError('每次最多选择三份材料。',400,'bad_materials');
for(const fileId of selected){const f=p.files.find(f=>f.id===fileId);if(!f)throw new AiError('所选材料不属于当前项目。',403,'foreign_material');let obj=await bucket.get(prefix+'files/'+fileId);if(!obj||(finalRoom?obj.customMetadata?.purpose!=='final':obj.customMetadata?.project!==p.id))throw new AiError('材料不存在或无权访问。',404,'material_missing');
if(f.type==='skp'){const m=finalRoom?f.conversion||{}:await modelSnapshot(bucket,prefix,fileId);sources.push({id:'model-'+fileId,label:f.name+' · 模型元数据',readStatus:'metadata',category:f.category||'模型',purpose:f.purpose||'',versionLabel:f.versionLabel||'',text:JSON.stringify({filename:f.name,status:m.status,resultId:m.resultId,metadata:m.metadata||null}),fileId,resultId:m.resultId||null});continue}
if(f.type==='pdf'&&(!finalRoom||!data.pdfSelections?.some(row=>row.fileId===fileId))&&typeof f.extractedText==='string'&&f.extractedText.trim())sources.push({id:'extracted-'+fileId,label:f.name+' · 浏览器提取文字（需核对）',readStatus:'text-extraction',fileId,text:f.extractedText.slice(0,12000)});
if(finalRoom&&f.type==='pdf'){
 const requested=data.pdfSelections?.find(row=>row.fileId===fileId);
 for(const row of requested?.pages||f.pdfPages||[])if(row.text.trim())sources.push({id:'text-'+fileId+'-'+row.page,label:f.name+' · 第 '+row.page+' 页提取文字',readStatus:'text-extraction',fileId,page:row.page,text:row.text});
 const preview=config.vision&&(!requested||requested.pages.some(row=>row.page===1))&&f.previewId&&await bucket.get(prefix+'files/'+f.previewId);
 obj=preview?.customMetadata?.parentId===fileId?preview:null;
}
if(!config.vision||!obj||(config.provider==='deepseek'&&obj.customMetadata.type==='pdf')){sources.push({id:'file-'+fileId,label:f.name+' · 文件清单',readStatus:'list-only',category:f.category||'未分类',purpose:f.purpose||'',versionLabel:f.versionLabel||'',text:'存在文件 '+f.name+'，此条只提供文件名。',fileId});continue}
const bytes=await readBody(new Response(obj.body),4*1024*1024);bytesTotal+=bytes.length;if(bytesTotal>4*1024*1024)throw new AiError('所选图纸总量超过 4 MB，请减少或压缩材料。',413,'material_limit');const type=obj.customMetadata.type;if(!['png','jpg','pdf'].includes(type))throw new AiError('当前AI支持PNG、JPG和PDF图纸。',400,'bad_material');const sourceId='file-'+fileId;sources.push({id:sourceId,label:f.name+(obj.customMetadata?.parentId?' · PDF 第 '+obj.customMetadata.page+' 页':''),category:f.category||'未分类',purpose:f.purpose||'',versionLabel:f.versionLabel||'',text:'附件内容见紧随其后的图片或 PDF。来源ID '+sourceId,fileId,sha256:await hash(bytes),attachmentType:type,readStatus:'content',derivedFrom:obj.customMetadata?.parentId?{fileId:obj.customMetadata.parentId,page:Number(obj.customMetadata.page)}:null});attachments.push({type:'input_text',text:'下一个附件的来源ID为 '+sourceId+'，名称 '+f.name});if(type==='pdf')attachments.push({type:'input_file',filename:f.name,file_data:'data:application/pdf;base64,'+base64(bytes)});else attachments.push({type:'input_image',detail:'low',image_url:'data:image/'+(type==='jpg'?'jpeg':'png')+';base64,'+base64(bytes)});
}
if(!Array.isArray(data.views||[])||(data.views||[]).length>3)throw new AiError('最多提供三个模型视角。',400,'bad_views');if((data.views||[]).length&&!config.vision)throw new AiError('当前服务仅支持文字点评，不能读取模型视图。',400,'vision_unsupported');
for(const view of data.views||[]){
 if(!view||!selected.includes(view.fileId))throw new AiError('模型视图未关联所选材料。',400,'bad_view');
 const m=finalRoom?p.files.find(f=>f.id===view.fileId)?.conversion:await modelSnapshot(bucket,prefix,view.fileId);
 if(m?.status!=='ready'||m.resultId!==view.resultId)throw new AiError('模型视图对应的转换版本已改变，请重新打开模型。',409,'model_changed');
 const camera=view.camera;
 const coords=v=>Array.isArray(v)&&v.length===3&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<1e10);
 if(finalRoom&&(!coords(camera?.position)||!coords(camera?.target)))throw new AiError('模型视角缺少可定位的相机信息。',400,'bad_view');
 const bytes=imageBytes(view.dataUrl);bytesTotal+=bytes.length;
 if(bytesTotal>5*1024*1024)throw new AiError('图纸与视图总量超过当前预算。',413,'material_limit');
 const sourceId='view-'+(views.length+1),label=clip(view.label||'模型视图',40);
 sources.push({id:sourceId,label:'模型视图 · '+label,readStatus:'content',fileId:view.fileId,resultId:view.resultId});
 views.push({id:sourceId,label,fileId:view.fileId,resultId:view.resultId,sha256:await hash(bytes),dataUrl:view.dataUrl,
   ...(finalRoom?{camera:{position:camera.position,target:camera.target}}:{})});
 attachments.push({type:'input_text',text:'下一个模型视图的来源ID '+sourceId+'；视角 '+label+'，只代表当前视角可见的内容。'},{type:'input_image',detail:'low',image_url:view.dataUrl});
}
if(sources.length>100)throw new AiError('汇报段落过多，请合并为主要段落。',413,'context_limit');return {context:{projectId:p.id,projectName:p.name,isTeachingExample:p.demo===true,sources},attachments,views}}
function validatePdfSelections(files,selections){
 if(!Array.isArray(selections)||selections.length>3)throw new AiError('点评图页选择无效。',400,'bad_pdf_selection');
 let pages=0,characters=0;
 const ids=new Set();
 for(const selection of selections){
   const file=files.find(row=>row.id===selection?.fileId&&row.type==='pdf');
   if(!file||ids.has(file.id)||!Array.isArray(selection.pages)||!selection.pages.length)
     throw new AiError('所选图页不属于本版 PDF。',400,'bad_pdf_selection');
   ids.add(file.id);
   const numbers=new Set();
   for(const row of selection.pages){
     if(!Number.isInteger(row?.page)||row.page<1||row.page>(file.pdfPageCount||2000)||numbers.has(row.page)||typeof row.text!=='string')
       throw new AiError('所选图页无效。',400,'bad_pdf_selection');
     numbers.add(row.page);pages++;characters+=row.text.length;
   }
 }
 if(pages>10||characters>12000)throw new AiError('最多选择 10 页、共 12000 字。',400,'bad_pdf_selection');
}
function finalCoverage(files,sources,views,pdfSelections=[]){
 return files.map(file=>{
   const entries=sources.filter(s=>s.fileId===file.id);
   const text=entries.filter(s=>s.readStatus==='text-extraction');
   const images=entries.filter(s=>s.attachmentType&&s.attachmentType!=='pdf');
   const modelViews=views.filter(v=>v.fileId===file.id).map(v=>({id:v.id,label:v.label}));
   return {fileId:file.id,name:file.name,type:file.type,textPages:text.map(s=>s.page).filter(Boolean),
     legacyText:text.some(s=>!s.page),pdfPageCount:file.pdfPageCount,pdfTruncated:file.pdfTruncated,
     selectedPages:pdfSelections.find(row=>row.fileId===file.id)?.pages.map(row=>row.page)||[],
     imagePages:images.map(s=>s.derivedFrom?.page).filter(Boolean),imageSent:images.length>0,
     modelViews,metadataOnly:modelViews.length===0&&file.type==='skp',listOnly:!text.length&&!images.length&&file.type!=='skp'};
 });
}
async function addIndex(bucket,key,run,readerPrefix){for(let n=0;n<4;n++){const old=await read(bucket,key);const list=[{id:run.id,kind:run.kind,createdAt:run.createdAt,...(readerPrefix?{readerPrefix}:{})},...(old?.value||[]).filter(x=>x.id!==run.id||x.readerPrefix!==readerPrefix)].slice(0,40);if(await cas(bucket,key,old,list))return}throw new AiError('生成记录暂时无法登记，请稍后重试。',503,'storage_busy')}
async function reserve(bucket,key,runId,limit){const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);for(let n=0;n<4;n++){const old=await read(bucket,key);const value=old?.value.day===day?old.value:{day,count:0};if(value.activeUntil>Date.now())throw new AiError('已有AI任务正在进行，请等待其完成后再操作。',429,'busy');if(value.count>=limit)throw new AiError('今天已达到 '+limit+' 次生成尝试的限额，明天可继续。',429,'daily_limit');const next={day,count:value.count+1,activeRun:runId,activeUntil:Date.now()+85000};if(await cas(bucket,key,old,next))return}throw new AiError('生成请求过于密集，请稍后重试。',429,'busy')}
async function release(bucket,key,runId){const old=await read(bucket,key);if(old?.value.activeRun===runId)await cas(bucket,key,old,{...old.value,activeRun:null,activeUntil:0})}

function renderAssistantProposal(project,proposal,allocateId){
  if(proposal.trace)return previewTraceOption(project,proposal.trace,proposal.selection,allocateId);
  return proposal.draft
    ? previewConceptOption(project,proposal.draft,proposal.selection,allocateId,proposal.fileIds)
    : previewStudioActions(project,proposal.actions,proposal.selection,proposal.mode,allocateId);
}

function replayAssistant(project, proposal) {
  let index=0;
  try{
    const result=renderAssistantProposal(project,proposal,()=>{
      const value=proposal.allocatedIds[index++];
      if(!value)throw Error('预览分配的编号不完整。');
      return value;
    });
    if(index!==proposal.allocatedIds.length)throw Error('预览需要重新生成。');
    return result;
  }catch(error){throw new AiError(error.message,409,'proposal_changed')}
}

async function assistantPreview(bucket,prefix,request,old,project,run,data) {
  if(run.kind!=='assistant'||run.status!=='succeeded')throw new AiError('这条记录没有可预览的画布修改。',400,'not_previewable');
  if([AUDIT_SKILL,COMPARE_SKILL].includes(run.assistantSkill)){
    if(request.headers.get('If-Match')!==old.etag)throw new AiError('工作稿已更新，请刷新后重试。',409,'state_conflict');
    return json({report:true,historic:await fingerprint(project,old.value.course)!==run.fingerprint});
  }
  const isConcept=run.assistantSkill===CONCEPT_SKILL;
  const isTrace=run.assistantSkill===TRACE_SKILL;
  const draft=isConcept&&Number.isInteger(data.variant)?run.output.alternatives[data.variant]:null;
  const trace=isTrace&&data.variant===0?run.output.trace:null;
  if(!draft&&!trace&&!run.output.actions?.length)throw new AiError('这条记录没有选中的预览。',400,'not_previewable');
  if((!isConcept&&!isTrace&&!['current','copy'].includes(data.mode))||data.optionId!==run.assistantSelection.optionId){
    throw new AiError('请选择生成建议时的方案。',400,'assistant_selection_invalid');
  }
  if(project.aiRunIds?.includes(run.id))throw new AiError('这条建议已有采用记录。',409,'already_applied');
  if(request.headers.get('If-Match')!==old.etag)throw new AiError('工作稿已更新，请刷新后重试。',409,'state_conflict');
  if(await fingerprint(project,old.value.course)!==run.fingerprint)throw new AiError('工作稿已变化，请基于当前方案发起新建议。',409,'source_changed');
  const proposalId=await hash(run.id+':studio-preview:'+(isConcept?'concept-'+data.variant:isTrace?'trace':data.mode));
  const key=prefix+'ai/previews/'+proposalId+'.json';
  let record=await read(bucket,key);
  if(!record){
    const proposal={id:proposalId,runId:run.id,projectId:project.id,mode:data.mode,
      fingerprint:run.fingerprint,selection:run.assistantSelection,allocatedIds:[],
      ...(isConcept?{draft,fileIds:[...new Set(run.sources.filter(source=>source.fileId&&draft.sourceIds.includes(source.id)).map(source=>source.fileId))]}:
        trace?{trace}:{actions:run.output.actions})};
    let result;
    try{
      result=renderAssistantProposal(project,proposal,()=>{
        const value=crypto.randomUUID();proposal.allocatedIds.push(value);return value;
      });
    }catch(error){throw new AiError(error.message,400,'invalid_proposal')}
    if(await cas(bucket,key,null,proposal))return json({proposalId,preview:result.preview});
    record=await read(bucket,key);
    if(!record)throw new AiError('预览正在保存，请稍后重试。',503,'storage_busy');
  }
  return json({proposalId,preview:replayAssistant(project,record.value).preview});
}

function assistantReceipt(project,run,proposalId){
  const receipt=project.aiAssistantReceipts?.find(item=>item.runId===run.id);
  if(receipt?.proposalId===proposalId)return receipt.result;
  if(run.assistantProposalId===proposalId&&run.assistantResult)return run.assistantResult;
  return null;
}
export async function aiApi(request,env,prefix,helpers){const url=new URL(request.url);if(!url.pathname.startsWith('/api/ai/'))return null;let c;const bucket=env.BUCKET,{readJson,limitedBody}=helpers;const stateKey=prefix+'state.json';
try{
const connectionResponse=await connectionApi(request,env,prefix,helpers);if(connectionResponse)return connectionResponse;
if(url.pathname==='/api/ai/runs'&&request.method==='GET'){const project=url.searchParams.get('projectId');if(!id(project))throw new AiError('项目无效。',400,'bad_project');const state=await read(bucket,stateKey);if(!state?.value.projects.some(p=>p.id===project))throw new AiError('项目不存在。',404,'project_missing');const index=await read(bucket,prefix+'ai/index/'+project+'.json');const runs=[];for(const entry of (index?.value||[]).slice(0,15)){const r=await read(bucket,prefix+'ai/runs/'+entry.id+'.json');if(r)runs.push({id:r.value.id,kind:r.value.kind,assistantSkill:r.value.assistantSkill,status:r.value.status,createdAt:r.value.createdAt,provider:r.value.provider,model:r.value.model,designStage:r.value.designStage||null,perspective:r.value.perspective||null,appliedAt:r.value.appliedAt||null})}return json({runs})}
const match=url.pathname.match(/^\/api\/ai\/runs\/([a-zA-Z0-9-]{1,80})(?:\/(apply|preview))?$/);
if(match){const runKey=prefix+'ai/runs/'+match[1]+'.json',record=await read(bucket,runKey);if(!record)throw new AiError('生成记录不存在或你无权访问。',404,'run_missing');const run=record.value;if(!match[2]&&request.method==='GET')return json({run});
if(match[2]==='preview'&&request.method==='POST'){
 const old=await read(bucket,stateKey),project=old?.value.projects.find(item=>item.id===run.projectId);
 if(!project)throw new AiError('项目不存在。',404,'project_missing');
 return await assistantPreview(bucket,prefix,request,old,project,run,await readJson(request,4000));
}
if(match[2]==='apply'&&request.method==='POST'){if(run.finalRoomId)throw new AiError('作品评阅记录已保存在作品中。',400,'final_review');if(run.kind==='followup')throw new AiError('追问回答独立保存在对话记录中，请自行判断和改写。',400,'followup_reference');if(run.status!=='succeeded')throw new AiError('本次生成尚未成功，不能写入工作台。',409,'not_ready');const old=await read(bucket,stateKey),p=old?.value.projects.find(p=>p.id===run.projectId);if(!p)throw new AiError('项目不存在。',404,'project_missing');if(p.trashedAt)throw new AiError('请先恢复回收站中的草稿。',409,'project_archived');
let proposalId='';
if(run.kind==='assistant'){
 const data=request.body?await readJson(request,4000):{};
 proposalId=data.proposalId;
 if(typeof proposalId!=='string'||!/^[a-f0-9]{64}$/.test(proposalId))throw new AiError('请先预览并确认要采用的修改。',400,'preview_required');
 if(p.aiRunIds?.includes(run.id)){
   const result=assistantReceipt(p,run,proposalId);
   if(!result)throw new AiError('本次建议已通过另一项预览采用。',409,'already_applied');
   return json({state:old.value,etag:old.etag,alreadyApplied:true,assistantResult:result});
 }
}
if(request.headers.get('If-Match')!==old.etag)throw new AiError('工作稿已在其他位置变化，请刷新后再写入。',409,'state_conflict');if(p.aiRunIds?.includes(run.id))return json({state:old.value,etag:old.etag,alreadyApplied:true});if(await fingerprint(p,old.value.course)!==run.fingerprint)throw new AiError('材料或汇报已修改，本次AI结果基于旧版本。请查看原始依据或重新生成。',409,'source_changed');
let assistantResult=null;
if(run.kind==='assistant'){
 const proposal=(await read(bucket,prefix+'ai/previews/'+proposalId+'.json'))?.value;
 if(!proposal||proposal.runId!==run.id||proposal.projectId!==p.id||proposal.fingerprint!==run.fingerprint)throw new AiError('预览不存在或已过期，请重新预览。',409,'proposal_changed');
 const {project,preview}=replayAssistant(p,proposal);
 project.workflow=validateWorkflow(project.workflow,p.workflow,project);
 Object.assign(p,project);
 const {summary,optionId,createdIds,changedIds}=preview;
 assistantResult={summary,optionId,createdIds,changedIds};
 p.aiAssistantReceipts=[...(p.aiAssistantReceipts||[]),{runId:run.id,proposalId,result:assistantResult}].slice(-40);
}
else if(run.kind==='layout'){p.workflow=p.workflow||emptyWorkflow(p);if(p.workflow.aiCandidates.length>=60)throw new AiError('候选区已达到60条，请保留生成记录并整理现有设计。',400,'candidate_limit');const out=run.output;p.workflow.aiCandidates.push({id:await hash(run.id+':layout'),runId:run.id,stage:4,perspective:run.perspective,proposal:{title:out.title,strategy:out.strategy,actions:['布置了 '+out.plan.spaces.length+' 个可编辑空间块。','请结合功能清单与几何检查继续调整。'],sourceIds:out.sourceIds,checks:out.checks},layout:out.plan,createdAt:run.createdAt,provider:run.provider,model:run.model});}
else if(run.kind==='design'){p.workflow=p.workflow||emptyWorkflow(p);if(p.workflow.aiCandidates.length+run.output.proposals.length>60)throw new AiError('本项目已保存60个设计候选，请保留生成记录并在方案区整理现有候选。',400,'candidate_limit');for(let i=0;i<run.output.proposals.length;i++)p.workflow.aiCandidates.push({id:await hash(run.id+':'+i),runId:run.id,stage:run.designStage,perspective:run.perspective,proposal:run.output.proposals[i],createdAt:run.createdAt,provider:run.provider,model:run.model});}
else if(run.kind==='draft'){p.draft=run.output.paragraphs.map(x=>x.heading+'\n'+x.text+(x.missingEvidence.length?'\n待补充：'+x.missingEvidence.join('；'):'' )+'\n依据：'+x.sourceIds.map(id=>run.sources.find(s=>s.id===id)?.label||id).join('、')).join('\n\n');p.aiDraft={runId:run.id,source:'AI · '+run.provider+' · '+run.model,createdAt:run.createdAt,questions:run.output.questions};p.stage=Math.max(p.stage,1);}
else{p.feedback.push(...run.output.comments.map((f,i)=>({...f,id:run.id+'-'+i,location:run.sources.find(s=>s.id===f.sourceId)?.label||'项目材料',status:'待回应',source:'AI · '+run.provider+' · '+run.model,sourceKind:'ai',runId:run.id,version:'生成依据 '+run.createdAt,materialViewLabel:run.views?.find(v=>v.id===f.sourceId)?.label||null,materialVersionId:run.sources.find(s=>s.id===f.sourceId)?.resultId||null,materialFileId:run.sources.find(s=>s.id===f.sourceId)?.fileId||null,response:null,history:[]})));p.stage=Math.max(p.stage,3)}
p.aiRunIds=[...(p.aiRunIds||[]),run.id];p.updatedAt=now();old.value.updatedAt=now();if(new TextEncoder().encode(JSON.stringify(old.value)).length>4*1024*1024)throw new AiError('项目档案已达到容量上限，请先导出记录。',413,'state_limit');const saved=await cas(bucket,stateKey,old,old.value);if(!saved)throw new AiError('保存发生冲突，请刷新后重新写入。',409,'state_conflict');await cas(bucket,runKey,record,{...run,appliedAt:now(),...(assistantResult?{assistantResult,assistantProposalId:proposalId}:{})});return json({state:old.value,etag:saved.etag,...(assistantResult?{assistantResult}:{})})}
throw new AiError('不支持此操作。',405,'method_not_allowed')}
if(url.pathname==='/api/ai/generate'&&request.method==='POST'){
c=await resolvedAiConfig(env,bucket,prefix);if(!c.configured)throw new AiError('网站 AI 尚未启用，请联系管理员完成网站服务配置。',503,'not_configured');if(!allowed(c,request))throw new AiError('当前账号尚未获得AI调用权限，请联系网站管理者。',403,'ai_forbidden');
const data=await readJson(request,3*1024*1024);if(!id(data.projectId)||!id(data.requestId)||!['draft','review','followup','design','layout','assistant',HOUSE_KIND].includes(data.kind))throw new AiError('生成请求格式不正确。',400,'bad_request');if(['design','layout'].includes(data.kind)&&(!Number.isInteger(data.designStage)||data.designStage<1||data.designStage>6||typeof data.designObjective!=='string'||!data.designObjective.trim()||data.designObjective.length>2000||!DESIGN_PERSPECTIVES.includes(data.perspective)))throw new AiError('请明确设计阶段、生成目标与讨论视角。',400,'bad_design_request');if(data.kind==='layout'&&(!data.layoutCanvas||!['width','depth'].every(k=>typeof data.layoutCanvas[k]==='number'&&Number.isFinite(data.layoutCanvas[k])&&data.layoutCanvas[k]>=1&&data.layoutCanvas[k]<=1000)||data.designStage!==4))throw new AiError('请设置1至1000米的布局画布。',400,'bad_layout_request');if(data.kind==='layout')data.layoutCanvas={width:data.layoutCanvas.width,depth:data.layoutCanvas.depth};if(data.kind==='assistant'){if(typeof data.assistantInput!=='string'||!data.assistantInput.trim()||data.assistantInput.length>2000||!data.assistantSelection||!id(data.assistantSelection.optionId)||!Array.isArray(data.assistantSelection.spaceIds)||data.assistantSelection.spaceIds.length>10||data.assistantSelection.spaceIds.some(s=>!id(s))||!Array.isArray(data.assistantMessages||[])||(data.assistantMessages||[]).length>6||(data.assistantMessages||[]).some(m=>!['user','assistant'].includes(m.role)||typeof m.text!=='string'||m.text.length>2000))throw new AiError('对话或当前选择无效，请重新选择方案。',400,'assistant_request_invalid')}
if(data.assistantSkill!==undefined&&(data.kind!=='assistant'||!Object.hasOwn(STUDIO_SKILL_LABELS,data.assistantSkill))){
 throw new AiError('当前建筑技能不可用。',400,'assistant_skill_invalid');
}
if(data.assistantSkill===COMPARE_SKILL&&(!Array.isArray(data.assistantCompareOptionIds)||
    data.assistantCompareOptionIds.length!==2||new Set(data.assistantCompareOptionIds).size!==2||
    !data.assistantCompareOptionIds.every(id))){
 throw new AiError('请选择同一个项目下的两个不同方案。',400,'compare_selection_invalid');
}
const houseTask=data.kind===HOUSE_KIND;
const houseProvider=houseTask?data.houseSource?.provider:undefined;
if(houseTask&&(!data.finalRoomId||!id(data.submissionVersionId)||!data.houseSource||
   typeof data.houseSource.reference!=='string'||data.houseSource.reference.length>700||
   (houseProvider!==undefined&&!['openai','deepseek-pro',FURNITURE_DRAWING,...drawingPipelineProviders].includes(houseProvider)))){
 throw new AiError('请选择本版户型图、页码和有效的尺寸依据。',400,'house_source_invalid');
}
const drawingStage=houseProvider===FURNITURE_DRAWING?HOUSE_FURNITURE:
  houseProvider===FLASH_DRAWING?HOUSE_FLASH_READ:houseProvider===PRO_DRAWING?HOUSE_PRO_BUILD:null;
const drawingImageStage=drawingStage===HOUSE_FLASH_READ||drawingStage===HOUSE_FURNITURE;
let finalRoom=null,finalSnapshot=null,courseReview=null,houseInput=null,reviewedTrace=null,drawingEvidence=null;
if(data.finalRoomId){
 if((data.kind!=='review'&&!houseTask)||!id(data.finalRoomId)||data.projectId!=='final-'+data.finalRoomId)throw new AiError('作品评阅请求无效。',400,'bad_final');
 finalRoom=await read(bucket,'review-rooms/'+data.finalRoomId+'.json');
 const room=finalRoom?.value;
 if(room?.kind!=='final'||room.trashedAt)throw new AiError('作品不存在或无权请求点评。',403,'foreign_final');
 if(houseTask&&room.ownerPrefix!==prefix)throw new AiError('请由作品作者生成户型设计器。',403,'house_owner_required');
 if(room.ownerPrefix!==prefix){
   const scope=new URL(request.url);
   scope.searchParams.set('classroom',data.classroom?.id||'');
   scope.searchParams.set('task',data.classroom?.taskId||'');
   courseReview=await classroomGrant(bucket,scope,request.headers.get('oai-authenticated-user-id'),room);
   if(courseReview?.role!=='reviewer'||!courseReview.versions.includes(data.submissionVersionId))
     throw new AiError('只能为已提交到本课程的版本发起点评。',403,'foreign_final');
 }
 if(data.submissionVersionId!==undefined&&!id(data.submissionVersionId))throw new AiError('作品评阅版本无效。',400,'bad_final_version');
 data.submissionVersionId??=room.version.id;
 try{finalSnapshot=await finalVersion(bucket,room,data.submissionVersionId)}
 catch(error){throw new AiError(error.message,error.status||500,'final_version_missing')}
 if(houseTask){
   try{houseInput={...houseSource(finalSnapshot,data.houseSource),reference:data.houseSource.reference.trim(),
     ...(houseProvider?{provider:houseProvider}:{})};
     if(houseProvider==='deepseek-pro'){
       reviewedTrace=reviewedTraceInput(data.houseSource.trace);
       houseInput.traceHash=await hash(JSON.stringify(reviewedTrace));
     }else if(drawingImageStage){
       houseInput.canvas=drawingCanvasSize(data.houseSource.canvas);
       const image=data.houseSource.pageImage;
       reviewImageBytes(image,2300000);
       houseInput.imageHash=await hash(image);
     }else if(drawingStage===HOUSE_PRO_BUILD){
       const flashId=data.houseSource.flashRunId;
       if(!id(flashId))throw new AiError('请先用 Flash 读取所选图纸。',400,'house_flash_required');
       const flash=(await read(bucket,prefix+'ai/runs/'+flashId+'.json'))?.value;
       if(!matchesDrawingRun(flash,room.id,finalSnapshot.id,houseInput,FLASH_DRAWING)||
          flash.houseSource.reference!==houseInput.reference)throw new AiError('Flash 读图记录与当前作品版本、页码或框选范围不一致。',400,'house_flash_mismatch');
       houseInput.flashRunId=flashId;
       drawingEvidence=flash.output;
     }
   }
   catch(error){if(error instanceof AiError)throw error;throw new AiError(error.message,400,'house_source_invalid')}
 }
}
const runKey=prefix+'ai/runs/'+data.requestId+'.json';
const retry=previous=>{
 if((previous.finalRoomId||null)!==(data.finalRoomId||null)||previous.projectId!==data.projectId||previous.kind!==data.kind||(data.kind==='assistant'&&(previous.assistantInput!==data.assistantInput||previous.assistantSkill!==data.assistantSkill||JSON.stringify(previous.assistantCompareOptionIds)!==JSON.stringify(data.assistantCompareOptionIds)||JSON.stringify(previous.assistantSelection)!==JSON.stringify(data.assistantSelection)))||(['design','layout'].includes(data.kind)&&(previous.designStage!==data.designStage||previous.designObjective!==data.designObjective||previous.perspective!==data.perspective||(data.kind==='layout'&&JSON.stringify(previous.layoutCanvas)!==JSON.stringify(data.layoutCanvas))))||(data.kind==='followup'&&(previous.question!==data.question||previous.rootRunId!==data.rootRunId||previous.commentIndex!==data.commentIndex||previous.parentRunId!==(data.parentRunId||null)))||
   (houseTask&&JSON.stringify(previous.houseSource)!==JSON.stringify(houseInput))||
   (finalRoom&&((previous.submissionVersionId||finalRoom.value.version.id)!==data.submissionVersionId||
     JSON.stringify(previous.pdfSelection||[])!==JSON.stringify((Array.isArray(data.pdfSelections)?data.pdfSelections:[]).map(row=>[row?.fileId,...(Array.isArray(row?.pages)?row.pages.map(page=>page?.page):[])]))))){
   throw new AiError('请求编号已用于其他任务。',409,'request_conflict');
 }
 return json({run:previous},previous.status==='running'?202:200);
};
const existing=await read(bucket,runKey);
if(existing)return retry(existing.value);
if(houseTask){
 if(houseProvider==='openai'){
   const vision=houseVisionConfig(env,c);
   if(!vision)throw new AiError('高精度户型识别当前未启用。请重新打开设置并选择可用模型。',503,'house_provider_unavailable');
   c=vision;
 }
 if(reviewedTrace){
   if(!c.managed||c.provider!=='deepseek')throw new AiError('图纸标注协助需要启用站点 DeepSeek。',503,'house_provider_unavailable');
   c={...c,model:'deepseek-v4-pro'};
 }
 if(drawingStage===HOUSE_FURNITURE){
   c=houseVisionConfig(env,c)||c;
   if(!c.vision&&c.managed&&c.provider==='deepseek')c={...c,model:'deepseek-flash',vision:true};
   if(!c.vision)throw new AiError('识别家具需要支持图片的 AI 模型。',400,'house_vision_required');
 }else if(drawingStage){
   if(!c.managed||c.provider!=='deepseek')throw new AiError('两段式读图需要启用站点 DeepSeek。',503,'house_provider_unavailable');
   c={...c,model:drawingStage===HOUSE_FLASH_READ?'deepseek-flash':'deepseek-v4-pro'};
 }
 if(!reviewedTrace&&!drawingStage&&!c.vision)throw new AiError('当前站点 AI 只能读取文字。可导入 HouseSpec JSON，或启用支持图像的模型。',400,'house_vision_required');
 if(await publishedHouse(bucket,finalRoom.value,finalSnapshot))throw new AiError('本版已有户型设计器。',409,'house_already_published');
}
let state,p;
if(finalRoom){
 state={etag:finalRoom.etag,value:{course:courseReview?.course||finalRoom.value.course}};p={...finalSnapshot.snapshot,id:data.projectId};
 data.fileIds=p.files.map(f=>f.id);if(!c.vision)data.views=[];
 if(data.pdfSelections!==undefined)validatePdfSelections(p.files,data.pdfSelections);
}else{state=await read(bucket,stateKey);p=state?.value.projects.find(p=>p.id===data.projectId)}
if(!p)throw new AiError('项目不存在或无权访问。',404,'project_missing');if(p.trashedAt)throw new AiError('请先恢复回收站中的草稿。',409,'project_archived');if(request.headers.get('If-Match')!==state.etag)throw new AiError('请先保存最新汇报，再生成AI内容。',409,'state_conflict');if(data.kind==='assistant'){const option=p.workflow?.options.find(o=>o.id===data.assistantSelection.optionId);if(!option||data.assistantSelection.spaceIds.some(id=>!option.plan?.spaces.some(s=>s.id===id)))throw new AiError('当前选择不属于此项目或已变化。',400,'assistant_selection_invalid')}if([CONCEPT_SKILL,TRACE_SKILL].includes(data.assistantSkill)&&p.workflow.options.length>=12)throw new AiError('项目已保留12个方案，请整理后再生成。',409,'option_limit');if(data.kind==='layout'&&(!p.workflow?.program?.length||p.workflow.program.some(r=>!(requirementAreas(r).referenceEachM2>0))||p.workflow.program.reduce((n,r)=>n+r.count,0)>24))throw new AiError('布局生成需要已保存的正数功能面积，需求总数量最多24个；较大的项目可先手动推演。',400,'layout_program_required');if(!data.finalRoomId&&data.kind==='review'&&!p.report.trim())throw new AiError('请先写个人汇报稿，再发起点评。',400,'report_missing');
let skillContext={};
if(data.assistantSkill===TRACE_SKILL){
 const plan=p.workflow.options.find(option=>option.id===data.assistantSelection.optionId).plan;
 const underlay=plan?.underlay;
 if(!underlay)throw new AiError('先在当前方案的「底图」中设置图片或 PDF 页。',400,'trace_underlay_required');
 if(!c.vision&&!plan.spaces.length)throw new AiError('当前 AI 只能读取文字。沿底图描出闭合空间后再试，或使用支持图像的站点 AI。',400,'trace_vision_required');
 skillContext={traceMode:c.vision?'image':'manual',traceSourceId:c.vision?'file-'+underlay.fileId:'canvas-trace'};
 if(c.vision){
   if(data.fileIds!==undefined&&(!Array.isArray(data.fileIds)||data.fileIds.length>3||new Set(data.fileIds).size!==data.fileIds.length))
     throw new AiError('每次最多选择三份材料。',400,'bad_materials');
   data.fileIds=[underlay.fileId,...(data.fileIds||[]).filter(id=>id!==underlay.fileId)].slice(0,3);
 }
}
if([AUDIT_SKILL,COMPARE_SKILL].includes(data.assistantSkill)){
 const ids=data.assistantSkill===COMPARE_SKILL?data.assistantCompareOptionIds:[data.assistantSelection.optionId];
 const options=ids.map(id=>p.workflow.options.find(option=>option.id===id));
 if(options.some(option=>!option?.plan?.spaces.length))throw new AiError('请先在要检查或对照的方案中放置空间。',400,'skill_empty_plan');
 skillContext={skillEvidence:options.map((option,index)=>studyEvidence(option,p.workflow,ids.length===1?'当前方案':index===0?'左案':'右案')),
   ...(ids.length===2?{assistantCompareOptionIds:ids}:{})};
}
let prepared,thread={};if(data.kind==='followup'){
 if(!id(data.rootRunId)||!Number.isInteger(data.commentIndex)||typeof data.question!=='string'||!data.question.trim()||data.question.length>2000)throw new AiError('请填写有效的点评追问。',400,'bad_followup');
 const root=(await read(bucket,prefix+'ai/runs/'+data.rootRunId+'.json'))?.value;
 if(!root||root.kind!=='review'||root.status!=='succeeded'||root.projectId!==p.id||!root.output.comments[data.commentIndex])throw new AiError('原始点评不存在或无权访问。',404,'review_missing');
 let conversation=[];if(data.parentRunId){if(!id(data.parentRunId))throw new AiError('对话编号无效。',400,'bad_thread');const parent=(await read(bucket,prefix+'ai/runs/'+data.parentRunId+'.json'))?.value;if(!parent||parent.status!=='succeeded'||parent.kind!=='followup'||parent.rootRunId!==root.id||parent.commentIndex!==data.commentIndex)throw new AiError('追问不属于同一条点评。',409,'thread_changed');conversation=[...(parent.conversation||[]),{role:'student',text:parent.question},{role:'assistant',text:parent.output.answer}];if(conversation.length>=16)throw new AiError('本轮已达到8次追问，请依据新材料发起一轮点评。',400,'thread_limit')}
 const attachments=[];let total=0;for(const source of root.sources.filter(s=>s.attachmentType)){if(source.attachmentType==='pdf'&&c.provider==='deepseek')throw new AiError('原点评包含 PDF 原件，当前模型不能继续读取。请使用原服务，或选页转图后重新点评。',400,'pdf_unsupported');if(!c.vision)throw new AiError('当前模型不能读取原点评中的图像，请切换到支持图片的模型。',400,'vision_unsupported');const obj=await bucket.get(prefix+'files/'+source.fileId);if(!obj||obj.customMetadata?.project!==p.id)throw new AiError('原点评材料已不可用。',409,'material_missing');const bytes=await limitedBody(new Response(obj.body),4*1024*1024);total+=bytes.length;if(total>4*1024*1024||await hash(bytes)!==source.sha256)throw new AiError('原点评材料校验失败，请发起新一轮点评。',409,'source_changed');const mime=source.attachmentType==='jpg'?'jpeg':source.attachmentType;attachments.push({type:'input_text',text:'原始来源 '+source.id+'：'+source.label},source.attachmentType==='pdf'?{type:'input_file',filename:source.label,file_data:'data:application/pdf;base64,'+base64(bytes)}:{type:'input_image',detail:'low',image_url:'data:image/'+mime+';base64,'+base64(bytes)})}
 for(const v of root.views||[]){if(!c.vision)throw new AiError('当前模型无法继续分析原模型视图。',400,'vision_unsupported');attachments.push({type:'input_text',text:'原始视图 '+v.id+'：'+v.label},{type:'input_image',detail:'low',image_url:v.dataUrl})}
 prepared={context:{projectId:p.id,projectName:p.name,isTeachingExample:root.teachingExample,sources:root.sources,reviewComment:root.output.comments[data.commentIndex],conversation:[...conversation,{role:'student',text:data.question.trim()}]},attachments,views:root.views||[]};thread={sourceFingerprint:root.fingerprint,rootRunId:root.id,commentIndex:data.commentIndex,parentRunId:data.parentRunId||null,question:data.question.trim(),conversation};
 }else if(drawingStage===HOUSE_PRO_BUILD){
   const {fileId,filename,page,reference}=houseInput,houseSourceId='house-drawing';
   const sources=[{id:houseSourceId,label:filename,fileId,page,readStatus:'text-extraction',text:'Flash 提取的墙线坐标和图纸标注。'}];
   thread.houseSource=houseInput;
   prepared={context:{houseSourceId,sources,reference,drawingEvidence},attachments:[],views:[]};
 }else if(drawingImageStage){
   const {fileId,filename,page,reference,canvas,crop}=houseInput,houseSourceId='house-drawing';
   const sources=[{id:houseSourceId,label:filename,fileId,page,readStatus:'content',text:crop?'作者框出的目标平面。仅依据这张裁选图识别。':'所选图纸页的高清图像。'}];
   thread.houseSource=houseInput;
   const drawingContext=drawingStage===HOUSE_FURNITURE?{furnitureDrawingSize:canvas}:{drawingSize:canvas};
   prepared={context:{houseSourceId,sources,reference,...drawingContext,drawingCrop:crop},
     attachments:[{type:'input_image',detail:'high',image_url:data.houseSource.pageImage}],views:[]};
 }else if(reviewedTrace){
   const {fileId,filename,page}=houseInput,houseSourceId='house-drawing';
   const sources=[{id:houseSourceId,label:filename,fileId,page,readStatus:'text-extraction',text:'作者核对的墙线与图纸文字。'}];
   thread.houseSource=houseInput;
   prepared={context:{houseSourceId,sources,reviewedTrace,reviewedWalls:reviewedTrace.spec.walls,
     labels:reviewedTrace.labels},attachments:[],views:[]};
 }else if(houseTask){
   const {fileId,filename,type,page,reference,crop}=houseInput;
   let dataUrl;
   try{
     if(crop||type==='pdf'){
       reviewImageBytes(data.houseSource.pageImage,crop?2300000:850000);
       dataUrl=data.houseSource.pageImage;
     }else{
       const entry=await bucket.get(prefix+'files/'+fileId);
       if(entry?.customMetadata?.purpose!=='final'||entry.customMetadata.type!==type)
         throw Error('本版底图文件不可用。');
       const bytes=await limitedBody(new Response(entry.body),4*1024*1024);
       dataUrl='data:image/'+(type==='jpg'?'jpeg':'png')+';base64,'+base64(bytes);
       reviewImageBytes(dataUrl,4*1024*1024*2);
     }
   }catch(error){throw new AiError(error.message,400,'house_source_unreadable')}
   const houseSourceId='house-drawing',label=filename+(type==='pdf'?' · 第 '+page+' 页':'');
   const pdfFile=type==='pdf'?finalSnapshot.snapshot.files.find(file=>file.id===fileId):null;
   const pageText=crop?null:pdfFile?.pdfPages?.find(item=>item.page===page)?.text?.trim().slice(0,4000);
   const text=crop?'作者从原图框出的目标平面。':pdfFile?'浏览器从所选 PDF 页渲染的图像。'+(pageText?'同页可选文字如下，数字须与图中所在位置核对。\n'+pageText:''):'提交版本中的原始户型图片。';
   const sources=[{id:houseSourceId,label,fileId,page,readStatus:'content',text}];
   if(reference)sources.push({id:'house-user-reference',label:'作者提供的尺寸条件',text:reference});
   thread.houseSource=houseInput;
   prepared={context:{projectId:p.id,projectName:p.name,houseSourceId,sources},
     attachments:[{type:'input_text',text:'户型底图 '+label},{type:'input_image',detail:'high',image_url:dataUrl}],views:[]};
 }else prepared=await contextFor(p,state.value.course,data,bucket,finalRoom?.value.ownerPrefix||prefix,c,limitedBody,!!data.finalRoomId);
 if(data.finalRoomId){
   thread.finalRoomId=data.finalRoomId;
   thread.submissionVersionId=finalSnapshot.id;
   if(data.pdfSelections)thread.pdfSelection=data.pdfSelections.map(row=>[row.fileId,...row.pages.map(page=>page.page)]);
   thread.coverage=finalCoverage(p.files,prepared.context.sources,prepared.views,data.pdfSelections);
   Object.assign(prepared.context,{submissionVersionId:finalSnapshot.id,versionNumber:finalSnapshot.number,coverage:thread.coverage});
   if(p.drawing)prepared.context.sources.push({id:'submitted-plan',label:'提交方案的平面数据',text:JSON.stringify(p.drawing.plan).slice(0,18000)});
 }if(['design','layout'].includes(data.kind)){thread={designStage:data.designStage,designObjective:data.designObjective,perspective:data.perspective};if(data.kind==='layout')Object.assign(thread,{layoutCanvas:data.layoutCanvas,layoutProgram:p.workflow.program.map(row=>({...row,area:requirementAreas(row).referenceEachM2,...requirementAreas(row)})),layoutRelationships:structuredClone(p.workflow.relationships||[])});Object.assign(prepared.context,thread);if(!p.workflow)prepared.context.sources.push({id:'workflow-'+data.designStage,label:DESIGN_STAGES[data.designStage-1].name,text:workflowStageText(p,data.designStage)})}if(data.kind==='assistant'){thread={assistantInput:data.assistantInput,assistantSelection:data.assistantSelection,assistantMessages:data.assistantMessages||[],...(data.assistantSkill?{assistantSkill:data.assistantSkill,...skillContext}:{})};if(data.assistantSkill){
   prepared.context.sources.push({id:'student-request',label:'本次设计要求',text:data.assistantInput});
   if(skillContext.traceMode==='manual')prepared.context.sources.push({
     id:'canvas-trace',label:'学生在底图上描绘的空间',text:'使用当前画布中的闭合空间和已设置的底图比例。'
   });
   if(skillContext.traceMode==='image'&&!prepared.context.sources.some(source=>source.id===skillContext.traceSourceId&&source.readStatus==='content'))
     throw new AiError('本次未能读取底图图片，请重新设置底图或调整图像服务。',400,'trace_image_unavailable');
 }Object.assign(prepared.context,thread,{assistantFacts:assistantFacts(p,data.assistantSelection),studioProject:{name:p.name,workflow:{...emptyWorkflow(p),program:p.workflow.program,options:p.workflow.options}}})}const run={id:data.requestId,kind:data.kind,funding:c.managed?'website':c.personal?'personal':'shared',...thread,projectId:p.id,status:'running',provider:c.label,model:c.model,createdAt:now(),fingerprint:await fingerprint(p,state.value.course),sources:prepared.context.sources,views:prepared.views,teachingExample:p.demo===true,usage:null};
if(!await cas(bucket,runKey,null,run)){const other=await read(bucket,runKey);return retry(other.value)}
const quotaKey=prefix+'ai/quota.json',siteLease=c.managed?await hash(prefix+run.id):null;
let reserved=false;
try{
 if(c.managed){
  await reserveSite(bucket,siteLease,c.siteDailyLimit);
 }else{
  await reserve(bucket,quotaKey,run.id,c.dailyLimit);
 }
 reserved=true;
 if(c.managed)await chargeSite(bucket,siteLease,c.siteDailyLimit);
 if(!houseTask)await addIndex(bucket,finalRoom?finalReviewIndex(finalRoom.value.ownerPrefix,data.finalRoomId,finalSnapshot.id):prefix+'ai/index/'+p.id+'.json',run,courseReview?prefix:undefined);const result=await callProvider(c,drawingStage||(reviewedTrace?HOUSE_TRACE_KIND:data.assistantSkill===CONCEPT_SKILL?'concept':data.assistantSkill||data.kind),prepared.context,prepared.attachments,limitedBody);const done={...run,status:'succeeded',completedAt:now(),...result};await bucket.put(runKey,JSON.stringify(done),{httpMetadata:{contentType:'application/json'}});return json({run:done});}
catch(e){const safe=e instanceof AiError?e:new AiError('生成记录暂时无法保存。请查看历史记录，避免重复调用。',503,'storage_error');await bucket.put(runKey,JSON.stringify({...run,status:'failed',completedAt:now(),error:safe.message,errorCode:safe.code}),{httpMetadata:{contentType:'application/json'}});throw safe}finally{
 if(reserved){
  if(c.managed)await releaseSite(bucket,siteLease);
  else await release(bucket,quotaKey,run.id);
 }
}
}
throw new AiError('接口不存在。',404,'not_found');
}catch(e){const error=e instanceof AiError?e:new AiError(e instanceof SyntaxError?'请求格式不正确。':'AI 操作暂时无法完成，请稍后重试。',e instanceof SyntaxError?400:500,'ai_error');return json({error:error.message,code:error.code},error.status)}
}
