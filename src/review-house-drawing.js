import {esc} from './materials.js';
import {readRequirementPage} from './studio-pdf.js';
import {drawingCropBounds,cropDrawingCanvas,cropDrawingEvidence} from './house-drawing-crop.js';
import {drawingDimension,drawingRoomLabel,drawingToHouseSpec,snapToWall,wallsFromLines} from './house-drawing-geometry.js';
import {furnitureReviewMarkup,mountFurnitureReview} from './review-house-furniture.js';

const imageLimit=2300000;
const maxEdge=2400;
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);

async function imageCanvas(url,edge){
  const response=await fetch(url);
  if(!response.ok)throw Error('无法打开此版本的原图。');
  const image=await createImageBitmap(await response.blob());
  try{
    const ratio=Math.min(1,edge/Math.max(image.width,image.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.width*ratio));canvas.height=Math.max(1,Math.round(image.height*ratio));
    const context=canvas.getContext('2d');
    context.fillStyle='white';context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas;
  }finally{image.close();}
}

export async function readHouseDrawingCanvas({file,page,url,crop,drawingVectors=false}){
  const edge=crop?3400:maxEdge;
  const pdf=file.type==='pdf'?await readRequirementPage(url,page,{
    maxEdge:edge,maxScale:crop?6:5,drawingVectors
  }):null;
  const full=pdf?.canvas||await imageCanvas(url,edge);
  if(!crop)return {canvas:full,pdf};
  const evidence=pdf&&drawingVectors?cropDrawingEvidence(pdf,drawingCropBounds(full,crop,maxEdge)):pdf;
  return {canvas:cropDrawingCanvas(full,crop,maxEdge),pdf:evidence};
}

export function drawingImage(canvas){
  let image=canvas.toDataURL('image/png');
  for(const quality of [.95,.86,.74,.62]){
    if(image.length<imageLimit)break;
    image=canvas.toDataURL('image/jpeg',quality);
  }
  if(image.length>=imageLimit)throw Error('图像内容过多，请裁出需要识别的单套户型后上传。');
  return image;
}

function furnitureImage(source){
  const canvas=document.createElement('canvas');
  canvas.width=source.width;canvas.height=source.height;
  const context=canvas.getContext('2d');
  context.drawImage(source,0,0);
  const image=context.getImageData(0,0,canvas.width,canvas.height);
  // Bring out faint CAD strokes in the model input while keeping white paper white.
  const contrast=Array.from({length:256},(_,n)=>Math.max(0,255-(255-n)*2.6));
  for(let i=0;i<image.data.length;i+=4){
    image.data[i]=contrast[image.data[i]];
    image.data[i+1]=contrast[image.data[i+1]];
    image.data[i+2]=contrast[image.data[i+2]];
  }
  context.putImageData(image,0,0);
  return drawingImage(canvas);
}

export async function runDrawingPipeline({form,room,etag,file,page,reference,api,progress,image,width,height,crop}){
  if(!form.isConnected)return null;
  const scope=JSON.stringify([room.id,room.version.id,file.id,page,reference,...(crop?[crop]:[])]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope));
  const storageKey='house-drawing-pipeline:'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  let saved;
  try{saved=JSON.parse(sessionStorage.getItem(storageKey)||'null');}catch{/* The open form still supports retry. */}
  if(form.drawingPipeline?.scope!==scope){
    const recent=saved&&Date.now()-saved.updatedAt<86400000?saved:null;
    form.drawingPipeline={scope,read:recent?.read,build:recent?.build,flashRunId:recent?.flashRunId};
  }
  if(!form.isConnected)return null;
  const state=form.drawingPipeline;
  const persist=()=>{
    const {read,build,flashRunId}=state;
    try{sessionStorage.setItem(storageKey,JSON.stringify({read,build,flashRunId,updatedAt:Date.now()}));}catch{/* Storage is optional. */}
  };
  const source={fileId:file.id,page,reference,crop};
  const submit=async(stage,details)=>{
    state[stage]??=crypto.randomUUID();
    persist();
    let run;
    try{
      ({run}=await api('/api/ai/generate',{method:'POST',headers:{'If-Match':etag},body:JSON.stringify({
        requestId:state[stage],kind:'house-plan',projectId:'final-'+room.id,finalRoomId:room.id,
        submissionVersionId:room.version.id,houseSource:{...source,...details}
      })}));
    }catch(error){if(error.status){delete state[stage];persist();}throw error;}
    if(run.status==='running')throw Error('这一步仍在处理，请稍候再次点击查看。');
    if(run.status!=='succeeded'){delete state[stage];persist();throw Error(run.error||'这一步未完成，请重试。');}
    return run;
  };
  if(!state.flashRunId){
    progress('DeepSeek Flash 正在从图纸提取墙线、门窗和标注…');
    const flash=await submit('read',{provider:'deepseek-flash-drawing',pageImage:image,canvas:{width,height}});
    state.flashRunId=flash.id;
    persist();
  }
  if(!form.isConnected)return null;
  progress('DeepSeek V4 Pro 正在整理墙线和房间…');
  let built;
  try{built=await submit('build',{provider:'deepseek-pro-drawing',flashRunId:state.flashRunId});}
  catch(error){throw Error('Flash 读图结果已保存。'+error.message);}
  try{sessionStorage.removeItem(storageKey);}catch{/* Storage is optional. */}
  return built;
}

export async function readDrawingSource({file,page,url,endpoint,api,progress,pipeline,crop}){
  progress(file.type==='pdf'?'正在读取所选 PDF 页…':'正在打开原图…');
  const {canvas,pdf}=await readHouseDrawingCanvas({file,page,url,crop,drawingVectors:true});
  const {width,height}=canvas;
  const image=drawingImage(canvas);
  const base={image,width,height,fileId:file.id,filename:file.name,page,crop,scale:12000/Math.max(width,height),scaleEstimated:true,
    furnitureImage:()=>furnitureImage(canvas)};
  let walls=wallsFromLines(pdf?.lines||[],width,height,{vector:true});
  let labels=pdf?.labels||[];
  const relevantLabels=rows=>rows.filter(row=>drawingDimension(row.text)||drawingRoomLabel(row.text)).slice(0,60);
  if(walls.length>=3)return {...base,walls,labels:relevantLabels(labels),method:'vector'};
  if(pipeline){
    const run=await pipeline({image,width,height});
    if(!run)return null;
    if(run.output.width!==width||run.output.height!==height)throw Error('AI 建模结果与底图尺寸不一致，请重新打开图纸。');
    return {...base,walls:run.output.walls,labels:run.output.labels,notes:run.output.notes,method:'pipeline',pipelineRunId:run.id};
  }
  let message='';
  progress('正在提取墙线和标注…');
  try{
    const {trace}=await api(endpoint+'/trace',{method:'POST',body:JSON.stringify({fileId:file.id,page,crop,image})});
    if(trace.width!==width||trace.height!==height)throw Error('识别结果与底图尺寸不一致。');
    const rasterLines=trace.segments.map(([ax,ay,bx,by])=>({a:[ax,ay],b:[bx,by]}));
    const rasterWalls=trace.walls.length>=3?trace.walls:wallsFromLines(rasterLines,width,height);
    if(rasterWalls.length>=walls.length)walls=rasterWalls.length?rasterWalls:trace.walls;
    labels=labels.length?labels:trace.labels;
  }catch(error){
    if([401,403,404,409].includes(error.status))throw error;
    message=error.message;
  }
  return {...base,walls,labels:relevantLabels(labels),method:'raster',message};
}

export function drawingEditorMarkup(room,trace){
  return `<form id="room-house-trace-form" data-version="${esc(room.version.id)}" class="house-drawing">
    <div class="house-drawing-tools">
      <button type="button" class="btn secondary" data-trace-tool="select" aria-pressed="true">选墙</button>
      <button type="button" class="btn secondary" data-trace-tool="draw" aria-pressed="false">补画墙线</button>
      <button type="button" class="btn secondary" data-trace-tool="scale" aria-pressed="false">两点定标</button>
      <button type="button" class="btn secondary" data-trace-remove disabled>删除所选墙</button>
      <button type="button" class="btn secondary" data-trace-undo disabled>撤销</button>
      ${trace.furnitureEnabled?'<button type="button" class="btn secondary" data-furniture-read>识别家具</button><button type="button" class="btn secondary" data-trace-tool="furniture" aria-pressed="false" hidden>摆放家具候选</button>':''}
    </div>
    <div class="house-drawing-board"><svg data-trace-svg viewBox="0 0 ${trace.width} ${trace.height}"
      aria-label="原图与候选墙线" role="img"><image href="${esc(trace.image)}" width="${trace.width}" height="${trace.height}"></image>
      <g data-trace-layer></g><g data-furniture-layer></g></svg></div>
    <p data-trace-status aria-live="polite"></p>
    ${trace.message?`<p>${esc(trace.message)}</p>`:''}
    ${trace.notes?.length?`<details><summary>AI 建模待核对</summary><ul>${trace.notes.map(note=>`<li>${esc(note)}</li>`).join('')}</ul></details>`:''}
    ${furnitureReviewMarkup(trace.furnitureEnabled)}
    <div class="house-drawing-tools">
      <label>定标距离（毫米） <input name="calibrationLength" type="number" min="40" max="200000" step="any" placeholder="在图上选两点"></label>
      <button type="button" class="btn secondary" data-set-trace-scale disabled>应用距离</button>
      <label>层高（毫米） <input name="height" type="number" min="1500" max="15000" step="1" placeholder="估算 2800"></label>
    </div>
    ${trace.labels.length?`<details><summary>读取到的尺寸和房间名</summary><ul>${trace.labels.map(row=>`<li>${esc(row.text)}</li>`).join('')}</ul></details>`:''}
    <div class="modal-actions">
      <button type="button" class="btn secondary" data-action="room-house-setup">重新选择</button>
      ${trace.assist&&trace.labels.length?'<button type="button" class="btn secondary" data-action="room-house-trace-assist">让 DeepSeek Pro 核对标注</button>':''}
      <button type="submit" class="btn primary">生成 2D／3D 预览</button>
      <output aria-live="polite"></output>
    </div>
  </form>`;
}

export function mountDrawingEditor(form,room,trace,loadFurniture){
  const svg=form.querySelector('[data-trace-svg]'),layer=form.querySelector('[data-trace-layer]');
  const status=form.querySelector('[data-trace-status]');
  let walls=structuredClone(trace.walls),mode='select',selected=-1,points=[],drag=null;
  let {scale,scaleEstimated}=trace;
  const history=[];
  const checkpoint=()=>{history.push({walls:structuredClone(walls),scale,scaleEstimated});if(history.length>30)history.shift();};
  const setTool=next=>{mode=next;points=[];};
  const line=(a,b,kind,extra='')=>`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" class="${kind}" ${extra}/>`;
  const edge=(a,b,f)=>a.map((n,i)=>n+(b[i]-n)*f);
  function render(){
    const method=trace.method==='pipeline'?'Flash 读图 / Pro 建模':trace.method==='vector'?'PDF 矢量路径':'图像读图';
    const hint=mode==='furniture'?'拖动紫色候选可校正位置。':mode==='draw'?'点墙体起点和终点。':
      mode==='scale'?'在图上选两个已知距离的点。':walls.length?'点击墙线选中后可拖动端点。蓝色短线是门窗候选。':'可点击「补画墙线」沿底图描出。';
    status.textContent=`${method} · ${walls.length} 段墙 · ${scaleEstimated?'比例估算':'已定标'}。${hint}`;
    const radius=Math.max(6,trace.width*.006);
    layer.innerHTML=walls.map(({a,b,openings},i)=>{
      const [from,to]=a[0]<b[0]||a[0]===b[0]&&a[1]<=b[1]?[a,b]:[b,a];
      return line(a,b,i===selected?'trace-wall selected':'trace-wall','data-wall="'+i+'"')+
        openings.map((hole,j)=>line(edge(from,to,hole.start),edge(from,to,hole.end),'trace-opening','data-wall="'+i+'" data-opening="'+j+'"')).join('')+
        (i===selected?[a,b].map(([x,y],j)=>`<circle cx="${x}" cy="${y}" r="${radius}" data-handle="${j}" class="trace-handle"/>`).join(''):'');
    }).join('')+points.map(([x,y])=>`<circle cx="${x}" cy="${y}" r="${radius}" class="trace-picked"/>`).join('')+
      (points.length===2?line(points[0],points[1],'trace-calibration'):'');
    for(const button of form.querySelectorAll('[data-trace-tool]'))button.setAttribute('aria-pressed',String(button.dataset.traceTool===mode));
    form.querySelector('[data-trace-remove]').disabled=selected<0;
    form.querySelector('[data-trace-undo]').disabled=mode==='furniture'||!history.length;
    form.querySelector('[data-set-trace-scale]').disabled=mode!=='scale'||points.length!==2;
    furniture.paint();
  }
  const at=event=>{
    const matrix=svg.getScreenCTM();
    if(!matrix)return null;
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    return [Math.max(0,Math.min(trace.width,p.x)),Math.max(0,Math.min(trace.height,p.y))];
  };
  const furniture=mountFurnitureReview(form,trace,{svg,at,editing:()=>mode==='furniture',load:loadFurniture,
    activate:()=>{selected=-1;setTool('furniture');render();}});
  form.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    if(button.dataset.traceTool){if(button.dataset.traceTool==='furniture')selected=-1;setTool(button.dataset.traceTool);render();return;}
    if(button.hasAttribute('data-trace-remove')&&selected>=0){checkpoint();walls.splice(selected,1);selected=-1;render();return;}
    if(button.hasAttribute('data-trace-undo')&&history.length){
      ({walls,scale,scaleEstimated}=history.pop());selected=-1;setTool('select');render();return;
    }
    if(button.hasAttribute('data-set-trace-scale')){
      const mm=form.elements.calibrationLength.valueAsNumber;
      const span=points.length===2?distance(...points):0;
      if(!form.elements.calibrationLength.checkValidity()||!Number.isFinite(mm)||span<4){
        status.textContent='请选择两个不同的位置并填写有效的距离。';return;
      }
      checkpoint();scale=mm/span;scaleEstimated=false;setTool('select');render();
    }
  });
  svg.addEventListener('pointerdown',event=>{
    if(event.button!==0||mode==='furniture')return;
    const p=at(event);if(!p)return;
    if(mode==='draw'||mode==='scale'){
      if(points.length===2)points=[];
      points.push(mode==='draw'?snapToWall(p,walls,-1,trace.width*.007):p);
      if(mode==='draw'&&points.length===2){
        if(distance(...points)>=4&&walls.length<180){
          checkpoint();walls.push({a:points[0],b:points[1],t:Math.max(3,150/scale),openings:[]});selected=walls.length-1;
        }
        points=[];
      }
      render();return;
    }
    const handle=event.target.dataset.handle;
    if(handle!==undefined&&selected>=0){
      drag={key:handle==='0'?'a':'b',index:selected,before:structuredClone(walls)};
      svg.setPointerCapture(event.pointerId);return;
    }
    const wall=event.target.dataset.wall;
    selected=wall===undefined?-1:Number(wall);render();
  });
  svg.addEventListener('pointermove',event=>{
    if(!drag)return;
    const p=at(event);if(!p)return;
    const wall=walls[drag.index],end=drag.key==='a'?wall.b:wall.a;
    const next=snapToWall(p,walls,drag.index,trace.width*.007);
    if(distance(next,end)<4)return;
    wall[drag.key]=next;render();
  });
  function endDrag(cancel){
    if(!drag)return;
    if(cancel)walls=drag.before;
    else if(JSON.stringify(drag.before)!==JSON.stringify(walls)){
      history.push({walls:drag.before,scale,scaleEstimated});if(history.length>30)history.shift();
    }
    drag=null;render();
  }
  svg.addEventListener('pointerup',()=>endDrag(false));
  svg.addEventListener('pointercancel',()=>endDrag(true));
  form.drawingResult=()=>({
    spec:drawingToHouseSpec({name:room.title,walls,scale,height:form.elements.height.valueAsNumber||2800,
      heightEstimated:!form.elements.height.value,labels:trace.labels,furniture:furniture.confirmed()}),
    drawing:{fileId:trace.fileId,page:trace.page,crop:trace.crop,scaleEstimated,pipelineRunId:trace.pipelineRunId},
    labels:trace.labels.map(row=>({name:row.text,at:row.at.map(n=>Math.round(n*scale*10)/10)}))
  });
  render();
}
