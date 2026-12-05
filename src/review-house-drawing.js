import {esc} from './materials.js';
import {readRequirementPage} from './studio-pdf.js';
import {drawingDimension,drawingRoomLabel,drawingToHouseSpec,snapToWall,wallsFromLines} from './house-drawing-geometry.js';

const imageLimit=2300000;
const maxEdge=2400;
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);

async function imageCanvas(url){
  const response=await fetch(url);
  if(!response.ok)throw Error('无法打开此版本的原图。');
  const image=await createImageBitmap(await response.blob());
  try{
    const ratio=Math.min(1,maxEdge/Math.max(image.width,image.height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.width*ratio));canvas.height=Math.max(1,Math.round(image.height*ratio));
    const context=canvas.getContext('2d');
    context.fillStyle='white';context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas;
  }finally{image.close();}
}

function drawingImage(canvas){
  let image=canvas.toDataURL('image/png');
  for(const quality of [.95,.86,.74,.62]){
    if(image.length<imageLimit)break;
    image=canvas.toDataURL('image/jpeg',quality);
  }
  if(image.length>=imageLimit)throw Error('图像内容过多，请裁出需要识别的单套户型后上传。');
  return image;
}

export async function readDrawingSource({file,page,url,endpoint,api,progress}){
  progress(file.type==='pdf'?'正在读取所选 PDF 页…':'正在打开原图…');
  const pdf=file.type==='pdf'?await readRequirementPage(url,page,{maxEdge,maxScale:5,drawingVectors:true}):null;
  const canvas=pdf?.canvas||await imageCanvas(url);
  const {width,height}=canvas;
  const image=drawingImage(canvas);
  let walls=wallsFromLines(pdf?.lines||[],width,height);
  let labels=pdf?.labels||[];
  let method=walls.length>=3?'vector':'raster',message='';
  if(method==='raster'){
    progress('正在提取墙线和标注…');
    try{
      const {trace}=await api(endpoint+'/trace',{method:'POST',body:JSON.stringify({fileId:file.id,page,image})});
      if(trace.width!==width||trace.height!==height)throw Error('识别结果与底图尺寸不一致。');
      const rasterLines=trace.segments.map(([ax,ay,bx,by])=>({a:[ax,ay],b:[bx,by]}));
      walls=trace.walls.length>=3?trace.walls:wallsFromLines(rasterLines,width,height);
      if(!walls.length)walls=trace.walls;
      labels=labels.length?labels:trace.labels;
    }catch(error){
      if([401,403,404,409].includes(error.status))throw error;
      message=error.message;
    }
  }
  labels=labels.filter(row=>drawingDimension(row.text)||drawingRoomLabel(row.text)).slice(0,60);
  return {image,width,height,fileId:file.id,filename:file.name,page,walls,labels,method,
    scale:12000/Math.max(width,height),scaleEstimated:true,message};
}

export function drawingEditorMarkup(room,trace){
  return `<form id="room-house-trace-form" data-version="${esc(room.version.id)}" class="house-drawing">
    <div class="house-drawing-tools">
      <button type="button" class="btn secondary" data-trace-tool="select" aria-pressed="true">选墙</button>
      <button type="button" class="btn secondary" data-trace-tool="draw" aria-pressed="false">补画墙线</button>
      <button type="button" class="btn secondary" data-trace-tool="scale" aria-pressed="false">两点定标</button>
      <button type="button" class="btn secondary" data-trace-remove disabled>删除所选墙</button>
      <button type="button" class="btn secondary" data-trace-undo disabled>撤销</button>
    </div>
    <div class="house-drawing-board"><svg data-trace-svg viewBox="0 0 ${trace.width} ${trace.height}"
      aria-label="原图与候选墙线" role="img"><image href="${esc(trace.image)}" width="${trace.width}" height="${trace.height}"></image>
      <g data-trace-layer></g></svg></div>
    <p data-trace-status aria-live="polite"></p>
    ${trace.message?`<p>${esc(trace.message)}</p>`:''}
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

export function mountDrawingEditor(form,room,trace){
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
    const method=trace.method==='vector'?'PDF 矢量路径':'图像读图';
    const hint=mode==='draw'?'点墙体起点和终点。':mode==='scale'?'在图上选两个已知距离的点。':walls.length?'点击墙线选中后可拖动端点。蓝色短线是门窗候选。':'可点击「补画墙线」沿底图描出。';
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
    form.querySelector('[data-trace-undo]').disabled=!history.length;
    form.querySelector('[data-set-trace-scale]').disabled=mode!=='scale'||points.length!==2;
  }
  const at=event=>{
    const matrix=svg.getScreenCTM();
    if(!matrix)return null;
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    return [Math.max(0,Math.min(trace.width,p.x)),Math.max(0,Math.min(trace.height,p.y))];
  };
  form.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    if(button.dataset.traceTool){setTool(button.dataset.traceTool);render();return;}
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
    if(event.button!==0)return;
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
      heightEstimated:!form.elements.height.value,labels:trace.labels}),
    drawing:{fileId:trace.fileId,page:trace.page,scaleEstimated},
    labels:trace.labels.map(row=>({name:row.text,at:row.at.map(n=>Math.round(n*scale*10)/10)}))
  });
  render();
}
