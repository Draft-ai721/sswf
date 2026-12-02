import {newOption,prepareStudio} from '../shared/studio-actions.js';
import {planMetrics,planOf,round,validatePlan} from '../shared/space-planning.js';


// Adapted from the upstream Architectural Concept Design workflow (MIT).
// https://github.com/Mhrnqaruni/ai-agent-skill-architectural-concept-design
export const conceptInstructions = [
  '调用建筑概念设计技能。先提取任务书和学生要求中的空间、面积、场地及相邻关系，再设计两种不同的空间组织。',
  '两套方案都用当前方案的画布尺寸，输出同尺度、单层、可编辑的矩形概念体块。原点在左上，x向右、y向下，单位米。',
  '比较入口、主要流线和关键空间关系。用 strategy 说明组织思路，用 circulation 说明从入口如何到达主要空间。',
  '每套放置1至12个空间。宽深至少0.5米，高度1至30米，所有块在画布内，相互不重叠。已保存的功能使用现有 programId；新增估算功能用空字符串并提供名称。',
  '当任务没有给出尺寸、朝向或场地条件时，把采用的假设列入 assumptions。把缺项、待验证条件及为何需要核对写入 checks。',
  '每套引用真实参与推演的来源ID，不能引用只有文件名或模型元数据的条目作为空间设计依据。两套方案须采用不同的空间组织，同一组体块整体平移不能算第二套。',
  'message 简短概括两个设计方向，questions 只列需要学生决定的问题。保留课程任务与学生明确提出的约束。'
].join('\n');

const string={type:'string'};
const number={type:'number'};
const array=items=>({type:'array',items});
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
export function conceptSchema(sourceIds){
  return object({
    message:string,
    alternatives:array(object({
      title:string,strategy:string,circulation:string,
      sourceIds:array({...string,enum:sourceIds}),
      assumptions:array(string),checks:array(string),
      spaces:array(object({programId:string,name:string,x:number,y:number,width:number,depth:number,height:number}))
    })),
    questions:array(string)
  });
}

const fail=message=>{throw Error('AI '+message);};
function text(value,max,optional=false){
  if(typeof value!=='string'||value.length>max||(!optional&&!value.trim()))fail('草稿的文字字段无效。');
  return value.trim();
}
function list(value,max,map,min=0){
  if(!Array.isArray(value)||value.length<min||value.length>max)fail('草稿的列表数量无效。');
  return value.map(map);
}

export function validateConceptOutput(value,sources,project,selection){
  const usable=new Set(sources.filter(source=>!['metadata','list-only'].includes(source.readStatus)).map(source=>source.id));
  const alternatives=list(value.alternatives,2,alternative=>{
    if(!alternative||typeof alternative!=='object')fail('草稿缺少方案内容。');
    return {
      title:text(alternative.title,100),
      strategy:text(alternative.strategy,700),
      circulation:text(alternative.circulation,700),
      sourceIds:[...new Set(list(alternative.sourceIds,8,source=>{
        if(!usable.has(source))fail('草稿引用了本次未读取的材料。');
        return source;
      },1))],
      assumptions:list(alternative.assumptions,5,item=>text(item,250)),
      checks:list(alternative.checks,5,item=>text(item,250)),
      spaces:list(alternative.spaces,12,space=>{
        if(!space||typeof space!=='object')fail('草稿缺少空间数据。');
        const {x,y,width,depth,height}=space;
        if(![x,y,width,depth,height].every(Number.isFinite))fail('草稿的空间尺寸无效。');
        return {name:text(space.name,80),programId:text(space.programId,80,true),x,y,width,depth,height};
      },1)
    };
  },2);
  const signatures=alternatives.map(alternative=>{
    const {preview}=previewConceptOption(project,alternative,selection,()=>crypto.randomUUID());
    const spaces=preview.option.plan.spaces;
    const minX=Math.min(...spaces.map(space=>space.x));
    const minY=Math.min(...spaces.map(space=>space.y));
    return spaces.map(({x,y,width,depth,height})=>[round(x-minX),round(y-minY),width,depth,height].join(',')).sort().join('|');
  });
  if(signatures[0]===signatures[1])fail('返回了相同的空间布局，请补充希望比较的设计方向。');
  return {message:text(value.message,1000),alternatives,questions:list(value.questions,4,item=>text(item,250))};
}

export function previewConceptOption(project,draft,selection,allocateId,fileIds=[]){
  const next=prepareStudio(project);
  const workflow=next.workflow;
  const original=workflow.options.find(option=>option.id===selection.optionId);
  if(!original)fail('草稿对应的原方案已变化。');
  if(workflow.options.length>=12)fail('草稿无法保存，项目最多保留12个方案。');
  const option=newOption(draft.title,allocateId);
  const estimates=new Map();
  const spaces=draft.spaces.map(({programId,name,...dimensions})=>{
    let requirement=programId?workflow.program.find(item=>item.id===programId):workflow.program.find(item=>item.name===name);
    if(programId&&!requirement)fail('草稿引用了不存在的功能需求。');
    if(!requirement){
      if(workflow.program.length>=80)fail('草稿的功能数量超出了项目容量。');
      requirement={id:allocateId(),name,area:round(dimensions.width*dimensions.depth),count:0,users:'',relation:'',origin:'estimate'};
      estimates.set(requirement.id,requirement);
      workflow.program.push(requirement);
    }
    if(estimates.has(requirement.id))requirement.count++;
    return {id:allocateId(),programId:requirement.id,...dimensions};
  });
  const {width,depth}=planOf(original);
  try{
    option.plan=validatePlan({width,depth,spaces},workflow.program,{maxSpaces:12,bounded:true});
  }catch(error){
    fail('草稿未通过画布检查。'+error.message);
  }
  const metrics=planMetrics(option.plan,workflow.program,workflow.relationships);
  if(metrics.overlaps.length)fail('草稿中存在重叠空间，请缩小范围或明确布局要求后重试。');
  option.strategy=draft.strategy;
  option.layout=draft.circulation;
  option.tradeoffs=[...draft.assumptions,...draft.checks].join('\n');
  option.fileIds=fileIds;
  workflow.options.push(option);
  workflow.active=4;
  workflow.stages[3].status='working';
  return {
    project:next,
    preview:{
      option,program:workflow.program,metrics,estimatedNames:[...estimates.values()].map(row=>row.name),
      optionId:option.id,createdIds:option.plan.spaces.map(space=>space.id),changedIds:[],
      summary:'保存了概念草稿“'+option.title+'”'
    }
  };
}
