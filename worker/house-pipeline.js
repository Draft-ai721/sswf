import {RoomError} from './concept-revisions.js';

export const HOUSE_FLASH_READ='house-flash-read';
export const HOUSE_PRO_BUILD='house-pro-build';
export const FLASH_DRAWING='deepseek-flash-drawing';
export const PRO_DRAWING='deepseek-pro-drawing';
export const drawingPipelineProviders=[FLASH_DRAWING,PRO_DRAWING];

const num={type:'number'},str={type:'string'},integer={type:'integer'};
const array=items=>({type:'array',items});
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const coordinate=array(num);
const openingType={type:'string',enum:['door','window','hole','sliding','double','slideWindow']};
const labelKind={type:'string',enum:['room','dimension']};
export const flashDrawingSchema=()=>object({
  walls:array(object({a:coordinate,b:coordinate,t:{type:['number','null']},
    openings:array(object({type:openingType,start:num,end:num}))})),
  labels:array(object({kind:labelKind,text:str,at:coordinate})),notes:array(str)
});
export const proDrawingSchema=()=>object({wallGroups:array(array(integer)),roomLabelIndexes:array(integer),notes:array(str)});

export const flashDrawingInstructions=[
  '读取唯一的目标户型图，提取实际可见的墙体中心线、门窗候选和标注。先看外轮廓，再沿隔墙逐段检查。忽略家具轮廓、轴线、尺寸引线、图框和图例。',
  '每点为 [x,y]，x 右 y 下，以整张图片为基准：左上 [0,0]，右下 [1000,1000]。墙厚 t 以图像长边的千分之一表示，拿不准填 null。不要使用毫米作为坐标。',
  '同一墙段的 a 在左，垂直墙 a 在上。门窗在墙上的距离用 0–1 的 start、end 表示，从 a 向 b。用 labels 记录可读的房间名或尺寸文字及其位置，保留原文。',
  '只写可见证据，不补画看不见的墙，不把同一面墙的两侧描边各算一面墙。若图纸模糊或一页有多套平面，notes 指明具体问题。没有可辨认的墙时 walls 给空数组。'
].join('\n');

export const proDrawingInstructions=[
  '依据 Flash 已提取的墙线和文字构建单层户型。用 wallGroups 选择并分组墙体证据，每组由 walls 里的索引组成，从 0 开始。',
  '保留可证实的主墙和隔墙。只有相接或重叠且在同一直线上的短段才放入一组。转角、T 形交接、明显门窗断口和不同方向的墙分开。单条墙用单元素数组。',
  '每个墙索引最多使用一次。roomLabelIndexes 是 labels 中确实属于房间名称的索引，禁止选尺寸数字。notes 写仍需对照原图核对的事项。不得补画来源没有的墙或推定承重。'
].join('\n');

function requireValue(ok,message){
  if(!ok)throw new RoomError(message);
}
const numberIn=(n,lo,hi)=>typeof n==='number'&&Number.isFinite(n)&&n>=lo&&n<=hi;
const normPoint=p=>Array.isArray(p)&&p.length===2&&p.every(v=>numberIn(v,0,1000));
const round=v=>Math.round(v*10)/10;
const distance=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const textValue=(s,max=160)=>typeof s==='string'?s.trim().replace(/\s+/g,' ').slice(0,max):'';
const notesOf=value=>(Array.isArray(value)?value:[value]).map(s=>textValue(s,200)).filter(Boolean).slice(0,8);
const forward=(a,b)=>a[0]<b[0]||a[0]===b[0]&&a[1]<=b[1];

export function drawingCrop(value){
  if(value===undefined)return undefined;
  const {x,y,width,height}=value||{};
  requireValue([x,y,width,height].every(Number.isInteger)&&x>=0&&y>=0&&width>=25&&height>=25&&
    x+width<=1000&&y+height<=1000,'图纸框选范围无效，请重新框选。');
  return {x,y,width,height};
}

export function drawingCanvasSize(value){
  const {width,height}=value||{};
  requireValue([width,height].every(n=>Number.isInteger(n)&&numberIn(n,1,2400)),'AI 读图尺寸无效，请重新打开底图。');
  return {width,height};
}

export function validateFlashDrawing(value,context){
  const {width,height}=context.drawingSize;
  const extent=Math.max(width,height),toPixels=([x,y])=>[round(x*width/1000),round(y*height/1000)];
  requireValue(Array.isArray(value.walls)&&value.walls.length<=180,'Flash 返回的墙线格式无效。');
  const walls=value.walls.flatMap(wall=>{
    if(!normPoint(wall?.a)||!normPoint(wall.b))return [];
    const p=toPixels(wall.a),q=toPixels(wall.b);
    if(distance(p,q)<4)return [];
    const same=forward(p,q),[a,b]=same?[p,q]:[q,p];
    const t=round(extent*(numberIn(wall.t,1,100)?wall.t:12)/1000);
    const openings=(Array.isArray(wall.openings)?wall.openings:[]).slice(0,35).flatMap(opening=>{
      const {type,start,end}=opening||{};
      if(!openingType.enum.includes(type)||!numberIn(start,0,1)||!numberIn(end,0,1)||start>=end)return [];
      return [{type,start:same?start:1-end,end:same?end:1-start}];
    });
    return [{a,b,t,openings}];
  });
  const notes=notesOf(value.notes);
  const hint=context.drawingCrop?'请核对框内是否包含完整墙线。':'若同页有多个平面，可点「框选一套平面」后重试。';
  requireValue(walls.length>=3,'Flash 未从这张图中提取出至少三段有效墙线。'+(notes.length?' '+notes[0]:'')+' '+hint);
  const labels=(Array.isArray(value.labels)?value.labels:[]).slice(0,60).flatMap(row=>{
    const text=textValue(row?.text,70);
    return text&&normPoint(row.at)&&labelKind.enum.includes(row.kind)?[{kind:row.kind,text,at:toPixels(row.at)}]:[];
  });
  return {width,height,walls,labels,notes};
}

function joinWallGroup(group,extent){
  if(group.length===1||group.some(wall=>wall.openings.length))return group;
  const base=group.reduce((longest,wall)=>distance(wall.a,wall.b)>distance(longest.a,longest.b)?wall:longest);
  const len=distance(base.a,base.b),x=(base.b[0]-base.a[0])/len,y=(base.b[1]-base.a[1])/len;
  const estimate=p=>[p[0]-base.a[0],p[1]-base.a[1]];
  const project=p=>{const [dx,dy]=estimate(p);return dx*x+dy*y;};
  const deviation=p=>{const [dx,dy]=estimate(p);return Math.abs(dx*y-dy*x);};
  const tolerance=Math.max(2,Math.min(8,extent*.004));
  if(group.some(wall=>[wall.a,wall.b].some(p=>deviation(p)>tolerance)))return group;
  const spans=group.map(wall=>[project(wall.a),project(wall.b)].sort((a,b)=>a-b)).sort((a,b)=>a[0]-b[0]);
  let end=spans[0][1];
  for(const [from,to] of spans.slice(1)){
    if(from>end+tolerance)return group;
    end=Math.max(end,to);
  }
  const at=s=>[round(base.a[0]+s*x),round(base.a[1]+s*y)];
  return [{a:at(spans[0][0]),b:at(end),t:base.t,openings:[]}];
}

export function validateProDrawing(value,context){
  const {walls,labels,width,height,notes}=context.drawingEvidence;
  const {wallGroups,roomLabelIndexes}=value;
  requireValue(Array.isArray(wallGroups)&&wallGroups.length<=walls.length&&wallGroups.every(group=>
    Array.isArray(group)&&group.length>0&&group.length<=walls.length),'Pro 返回了无效的墙线分组。');
  const used=new Set();
  const built=wallGroups.flatMap(group=>{
    const rows=group.map(index=>{
      requireValue(Number.isInteger(index)&&index>=0&&index<walls.length&&!used.has(index),'Pro 引用了不存在或重复的墙线。');
      used.add(index);
      return walls[index];
    });
    return joinWallGroup(rows,Math.max(width,height));
  });
  const coordinates=new Set();
  const result=built.filter(wall=>{
    const key=[wall.a.join(','),wall.b.join(',')].sort().join('/');
    if(coordinates.has(key))return false;
    coordinates.add(key);
    return true;
  });
  requireValue(result.length>=3,'Pro 未整理出足够的墙体。可以重新建模，或用原图描墙。');
  requireValue(Array.isArray(roomLabelIndexes)&&roomLabelIndexes.length<=labels.length&&roomLabelIndexes.every(index=>
    Number.isInteger(index)&&labels[index]?.kind==='room'),'Pro 返回了无效的房间标注编号。');
  const picked=new Set(roomLabelIndexes);
  return {width,height,walls:result,labels:labels.filter((row,index)=>row.kind==='dimension'||picked.has(index)),
    notes:[...new Set([...notes,...notesOf(value.notes)])].slice(0,8)};
}

export function matchesDrawingRun(run,roomId,versionId,source,provider){
  return run?.kind==='house-plan'&&run.status==='succeeded'&&run.finalRoomId===roomId&&
    run.submissionVersionId===versionId&&run.houseSource?.provider===provider&&
    run.houseSource.fileId===source.fileId&&run.houseSource.page===source.page&&
    JSON.stringify(run.houseSource.crop??null)===JSON.stringify(source.crop??null)&&Array.isArray(run.output?.walls);
}
