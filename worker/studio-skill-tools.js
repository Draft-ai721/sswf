import {areaOf,boundsOf,footprintOf,outsidePlan,round} from '../shared/plan-geometry.js';
import {copyOption,newOption,prepareStudio} from '../shared/studio-actions.js';
import {planMetrics,planOf,validatePlan} from '../shared/space-planning.js';
import {AUDIT_SKILL,COMPARE_SKILL,TRACE_SKILL} from '../shared/studio-skills.js';

// Workflow references are linked in README.md. The executable geometry uses the studio's own model.
const string={type:'string'};
const number={type:'number'};
const array=items=>({type:'array',items});
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const fail=message=>{throw Error('AI '+message);};
function text(value,max,required=true){
  if(typeof value!=='string'||value.length>max||(required&&!value.trim()))fail('建筑技能的文字结果无效。');
  return value.trim();
}
function list(value,max,map,min=0){
  if(!Array.isArray(value)||value.length<min||value.length>max)fail('建筑技能的结果数量无效。');
  return value.map(map);
}

export function studioSkillSchema(skill,sourceIds){
  const refs=array({...string,enum:sourceIds});
  if(skill===TRACE_SKILL)return object({
    message:string,title:string,sourceIds:refs,checks:array(string),questions:array(string),
    spaces:array(object({name:string,vertices:array(array(number))}))
  });
  return object({
    message:string,
    observations:array(object({title:string,comment:string,evidenceIds:array(string),sourceIds:refs})),
    questions:array(string)
  });
}

export const skillInstructions={
  [TRACE_SKILL]:[
    '执行底图转体块。traceMode 为 image 时，只从本次提供的底图图片中提取可以辨认的室内空间闭合轮廓。先参考整个图面，坐标原点是整张图片左上角，x 和 y 都是相对整张图片的0至1坐标。',
    '每个空间输出 name 和3至20个顺次连接的 vertices，最多12个空间。不要猜补不可辨认的墙、门窗或房间。空白、不适用或无法辨认时，spaces 为空并在 checks 说明需要补充什么。',
    'traceMode 为 manual 时，现有画布已有学生描出的空间，只就其几何和比例给核对建议，spaces 必须为空。以 traceSourceId 作为本次主要图纸或手绘轮廓依据。',
    '比例来自学生在画布已设置的底图比例。列出需要学生核对的轮廓。不要编造读到的尺寸、高度、门窗或合规结论。'
  ].join('\n'),
  [AUDIT_SKILL]:[
    '检查当前草稿。skillEvidence 是网站已算好的面积、目标、重叠、越界、空间关系或共边证据。按 evidenceIds 引用可定位的证据，提出可执行的检查或者画布调整建议。',
    '共边只代表边界接触，无法确认墙体构造、门洞或通行。草稿没有这些构件时，请把墙厚、门洞及通行列为待查。',
    '发现材料要求与几何不符时同时提供材料的 sourceIds 和计算证据ID。没有实测的条件放在 questions。'
  ].join('\n'),
  [COMPARE_SKILL]:[
    '从建筑概念设计出发对照左右两案。按 skillEvidence 中的左案和右案对照功能面积、空间组织、重叠和相邻关系。结合可读的任务书引用 sourceIds，引用图面计算时使用 evidenceIds。',
    '说明两案各自适合的条件与取舍。入口、流线、采光方向和场地条件须有依据，缺口放在 questions。没有证据的流线和用户体验不作事实判断。'
  ].join('\n')
};

function commonBoundary(first,second){
  const edges=space=>{
    const points=footprintOf(space);
    return points.map((point,index)=>[point,points[(index+1)%points.length]]);
  };
  const other=edges(second);
  let shared=0;
  for(const [[ax,ay],[bx,by]] of edges(first)){
    const length=Math.hypot(bx-ax,by-ay);
    if(length<.01)continue;
    const ux=(bx-ax)/length,uy=(by-ay)/length;
    for(const edge of other){
      if(edge.some(([x,y])=>Math.abs((x-ax)*uy-(y-ay)*ux)>.001))continue;
      const points=edge.map(([x,y])=>(x-ax)*ux+(y-ay)*uy);
      shared+=Math.max(0,Math.min(length,Math.max(...points))-Math.max(0,Math.min(...points)));
    }
  }
  return round(shared);
}

export function studyEvidence({plan,title,id},workflow,label){
  const program=new Map(workflow.program.map(row=>[row.id,row]));
  const names=new Map(plan.spaces.map(space=>[space.id,space.label||program.get(space.programId)?.name||'空间']));
  const metrics=planMetrics(plan,workflow.program,workflow.relationships);
  const prefix=label==='右案'?'right':'left';
  const bounds=new Map(plan.spaces.map(space=>[space.id,boundsOf(space)]));
  const evidence=[];
  const add=(kind,caption,detail,spaceIds=[])=>evidence.push({id:prefix+'-'+evidence.length,kind,caption,detail,spaceIds});
  add('summary','面积与空间数',metrics.area+' ㎡，'+metrics.placed+' 个空间，'+metrics.overlaps.length+' 组重叠，'+metrics.outside.length+' 个越界。');
  if(workflow.site.targetArea)add('requirement','场地任务面积','目标 '+workflow.site.targetArea+' ㎡，实画 '+metrics.area+' ㎡。');
  for(const space of plan.spaces){
    const {x,y,width,depth}=bounds.get(space.id);
    add('area',names.get(space.id),round(areaOf(space))+' ㎡ · 包络 '+round(width)+' × '+round(depth)+' m，'+
      '距画布左侧 '+round(x)+' m、上侧 '+round(y)+' m'+(outsidePlan(space,plan)?' · 超出画布':''),[space.id]);
  }
  for(const requirement of metrics.requirements){
    const excess=Math.max(0,requirement.placed-requirement.required);
    if((requirement.targetArea!==null&&requirement.deltaArea!==0)||requirement.missing||excess||!requirement.confirmed){
      const target=requirement.targetArea===null?'目标面积待定':'目标 '+requirement.targetArea+' ㎡';
      add('requirement',requirement.name+' · 功能要求',
        target+'，实画 '+requirement.actualArea+' ㎡。'+(requirement.missing?' 缺少 '+requirement.missing+' 个空间。':'')+
        (excess?' 多放置 '+excess+' 个空间。':'')+(!requirement.confirmed?' 需求仍待核对。':''),requirement.spaceIds);
    }
  }
  for(const pair of metrics.overlaps.slice(0,24)){
    add('overlap','空间重叠',pair.map(id=>names.get(id)).join('与')+'存在平面重叠。',pair);
  }
  for(const rule of metrics.rules){
    add('relationship','空间'+rule.kind,
      (program.get(rule.fromId)?.name||'空间')+'与'+(program.get(rule.toId)?.name||'空间')+
      '，设定 '+rule.distance+' m，'+(rule.actualDistance===null?'当前缺少可测的空间。':'实测边距 '+rule.actualDistance+' m，'+(rule.passed?'满足设定。':'待调整。')),
      rule.spaceIds);
  }
  const overlaps=new Set(metrics.overlaps.map(pair=>pair.join('/')));
  let found=0;
  for(let i=0;i<plan.spaces.length&&found<24;i++){
    for(let j=i+1;j<plan.spaces.length&&found<24;j++){
      const first=plan.spaces[i],second=plan.spaces[j];
      if(overlaps.has(first.id+'/'+second.id))continue;
      const a=bounds.get(first.id),b=bounds.get(second.id);
      if(Math.min(a.x+a.width,b.x+b.width)<Math.max(a.x,b.x)-.011||
         Math.min(a.y+a.depth,b.y+b.depth)<Math.max(a.y,b.y)-.011)continue;
      const length=commonBoundary(first,second);
      if(length>=.02){
        add('boundary','共边',names.get(first.id)+'与'+names.get(second.id)+'共边 '+length+' m。',[first.id,second.id]);
        found++;
      }
    }
  }
  return {optionId:id,label,title,evidence};
}

function readableSources(sources){
  return new Set(sources.filter(source=>!['metadata','list-only'].includes(source.readStatus)).map(source=>source.id));
}

export function validateStudioSkillOutput(value,skill,context){
  const sourceSet=readableSources(context.sources);
  const sourceRefs=(items,min=0)=>[...new Set(list(items,8,id=>{
    if(!sourceSet.has(id))fail('引用了本次未读取的材料。');
    return id;
  },min))];
  const message=text(value.message,1000);
  const questions=list(value.questions,5,item=>text(item,250));
  if(skill===TRACE_SKILL){
    const sourceIds=sourceRefs(value.sourceIds,1);
    if(!sourceIds.includes(context.traceSourceId))fail('底图结果缺少本次图纸依据。');
    const spaces=context.traceMode==='manual'?[]:list(value.spaces,12,space=>({
      name:text(space?.name,80),
      vertices:list(space.vertices,20,point=>{
        if(!Array.isArray(point)||point.length!==2||!point.every(value=>Number.isFinite(value)&&value>=0&&value<=1))
          fail('底图轮廓坐标超出了图纸。');
        return point;
      },3)
    }));
    const trace={title:text(value.title,100),sourceIds,checks:list(value.checks,6,item=>text(item,250)),
      spaces,mode:context.traceMode};
    if(spaces.length||trace.mode==='manual'){
      previewTraceOption(context.studioProject,trace,context.assistantSelection,()=>crypto.randomUUID());
      return {message,questions,trace};
    }
    return {message,questions,checks:trace.checks};
  }
  const evidence=new Set(context.skillEvidence.flatMap(group=>group.evidence.map(row=>row.id)));
  const observations=list(value.observations,6,row=>{
    const evidenceIds=[...new Set(list(row.evidenceIds,8,id=>{
      if(!evidence.has(id))fail('引用了不存在的草稿检查证据。');
      return id;
    }))];
    const sourceIds=sourceRefs(row.sourceIds);
    if(!evidenceIds.length&&!sourceIds.length)fail('草稿建议需要注明依据。');
    return {title:text(row.title,100),comment:text(row.comment,550),evidenceIds,sourceIds};
  });
  return {message,questions,observations};
}

function toCanvas([imageX,imageY],underlay){
  const angle=underlay.rotation*Math.PI/180;
  const x=imageX*underlay.width*underlay.scale,y=imageY*underlay.height*underlay.scale;
  return [round(underlay.x+x*Math.cos(angle)-y*Math.sin(angle)),round(underlay.y+x*Math.sin(angle)+y*Math.cos(angle))];
}

export function previewTraceOption(project,trace,selection,allocateId){
  const next=prepareStudio(project);
  const w=next.workflow;
  const original=w.options.find(option=>option.id===selection.optionId);
  if(!original||!original.plan?.underlay)fail('请先在当前方案设置底图。');
  if(w.options.length>=12)fail('项目最多保留12个方案，请整理后重试。');
  const {underlay,width,depth}=planOf(original);
  const option=trace.mode==='manual'?copyOption(original,trace.title,allocateId):newOption(trace.title,allocateId);
  const programByName=new Map(w.program.map(row=>[row.name,row]));
  const estimateIds=new Set();
  if(trace.mode==='image'){
    const spaces=trace.spaces.map(row=>{
      const geometry={kind:'polygon',vertices:row.vertices.map(point=>toCanvas(point,underlay))};
      let program=programByName.get(row.name);
      if(!program){
        if(w.program.length>=80)fail('项目的功能清单容量已用完。');
        program={id:allocateId(),name:row.name,count:0,area:round(areaOf({geometry})),origin:'estimate',users:'',relation:''};
        w.program.push(program);
        programByName.set(row.name,program);
        estimateIds.add(program.id);
      }
      if(estimateIds.has(program.id))program.count++;
      return {id:allocateId(),programId:program.id,geometry,height:3};
    });
    option.plan={width,depth,spaces,underlay};
  }
  try{option.plan=validatePlan(option.plan,w.program,{bounded:true});}
  catch(error){fail('底图轮廓未通过检查。请核对底图位置、比例或轮廓。'+error.message);}
  const metrics=planMetrics(option.plan,w.program,w.relationships);
  if(!metrics.placed)fail('底图没有可生成体块的闭合空间。');
  if(metrics.overlaps.length)fail('底图轮廓相互重叠，请检查图纸或描图。');
  option.strategy=trace.mode==='image'?'从底图识别的轮廓，需和原图核对。':'由学生在底图上描绘的空间。';
  option.tradeoffs=[...trace.checks,...(trace.mode==='image'?['体块初始高度为 3 m，可在体块视图调整。']:[])].join('\n');
  option.fileIds=[...new Set([...option.fileIds,underlay.sourceFileId,underlay.fileId])].slice(0,30);
  w.options.push(option);
  w.active=4;
  w.stages[3].status='working';
  return {project:next,preview:{option,program:w.program,metrics,optionId:option.id,
    createdIds:option.plan.spaces.map(space=>space.id),changedIds:[],summary:'保存了图纸体块“'+option.title+'”'}};
}
