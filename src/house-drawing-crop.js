const UNITS=1000;
const MIN_BOX=25;
const sourceKey=(file,page)=>file.id+'/'+page;
const clamp=(n,max)=>Math.max(0,Math.min(max,n));

export function currentHouseCrop(form,file,page){
  return form.houseCrop?.source===sourceKey(file,page)?form.houseCrop.region:undefined;
}

export function drawingCropBounds(source,crop,maxEdge){
  const left=Math.floor(source.width*crop.x/UNITS),top=Math.floor(source.height*crop.y/UNITS);
  const right=Math.ceil(source.width*(crop.x+crop.width)/UNITS),bottom=Math.ceil(source.height*(crop.y+crop.height)/UNITS);
  const width=right-left,height=bottom-top,ratio=Math.min(1,maxEdge/Math.max(width,height));
  return {left,top,width,height,outputWidth:Math.max(1,Math.round(width*ratio)),outputHeight:Math.max(1,Math.round(height*ratio))};
}

export function cropDrawingCanvas(source,crop,maxEdge){
  const {left,top,width,height,outputWidth,outputHeight}=drawingCropBounds(source,crop,maxEdge);
  const result=document.createElement('canvas');
  result.width=outputWidth;result.height=outputHeight;
  result.getContext('2d').drawImage(source,left,top,width,height,0,0,result.width,result.height);
  return result;
}

export function cropDrawingEvidence({lines=[],labels=[]},{left,top,width,height,outputWidth,outputHeight}){
  const scaleX=outputWidth/width,scaleY=outputHeight/height;
  const map=([x,y])=>[(x-left)*scaleX,(y-top)*scaleY];
  const right=left+width,bottom=top+height;
  return {
    lines:lines.flatMap(line=>{
      const {a,b}=line;
      let start=0,end=1;
      for(const [axis,min,max] of [[0,left,right],[1,top,bottom]]){
        const delta=b[axis]-a[axis];
        if(!delta){
          if(a[axis]<min||a[axis]>max)return [];
          continue;
        }
        const first=(min-a[axis])/delta,last=(max-a[axis])/delta;
        start=Math.max(start,Math.min(first,last));
        end=Math.min(end,Math.max(first,last));
        if(end<=start)return [];
      }
      const point=t=>map(a.map((n,i)=>n+(b[i]-n)*t));
      return [{...line,a:point(start),b:point(end),stroke:line.stroke*Math.sqrt(scaleX*scaleY)}];
    }),
    labels:labels.filter(({at:[x,y]})=>x>=left&&x<=right&&y>=top&&y<=bottom)
      .map(label=>({...label,at:map(label.at)}))
  };
}

export function houseCropFields(){
  return `<div class="house-crop-controls">
    <button class="btn secondary" type="button" data-action="room-house-crop">框选一套平面</button>
    <small data-house-crop-summary>同页有多个平面时，请只框选其中一套完整平面。</small>
  </div><section data-house-crop-panel hidden></section>`;
}

export function mountHouseCrop(form,file,page,canvas){
  const panel=form.querySelector('[data-house-crop-panel]');
  const source=sourceKey(file,page);
  const {width,height}=canvas;
  const preview=canvas.toDataURL('image/jpeg',.9);
  panel.hidden=false;
  panel.innerHTML=`<p>拖出矩形，圈住一套完整平面及其尺寸标注。</p>
    <div class="house-drawing-board house-crop-board">
      <svg viewBox="0 0 ${width} ${height}" data-house-crop-svg role="img" aria-label="框选图纸上的目标平面">
        <image href="${preview}" width="${width}" height="${height}"></image>
        <path data-house-crop-shade fill-rule="evenodd"></path>
        <rect data-house-crop-box></rect>
      </svg>
    </div>
    <div class="house-crop-controls">
      <button type="button" class="btn primary" data-house-crop-apply disabled>应用框选</button>
      <button type="button" class="btn secondary" data-house-crop-clear>使用整页</button>
      <button type="button" class="btn text" data-house-crop-close>关闭框选</button>
    </div>`;
  const svg=panel.querySelector('[data-house-crop-svg]'),rect=panel.querySelector('[data-house-crop-box]');
  const shade=panel.querySelector('[data-house-crop-shade]'),apply=panel.querySelector('[data-house-crop-apply]');
  const summary=form.querySelector('[data-house-crop-summary]');
  let region=currentHouseCrop(form,file,page),start=null,pointer=null,prior=null;
  function reshape(a,b){
    return {x:Math.min(a[0],b[0]),y:Math.min(a[1],b[1]),width:Math.abs(a[0]-b[0]),height:Math.abs(a[1]-b[1])};
  }
  function paint(){
    apply.disabled=!(region?.width>=MIN_BOX&&region?.height>=MIN_BOX);
    if(!region){rect.setAttribute('width','0');shade.setAttribute('d','');return;}
    const x=region.x*width/UNITS,y=region.y*height/UNITS,w=region.width*width/UNITS,h=region.height*height/UNITS;
    for(const [key,value] of Object.entries({x,y,width:w,height:h}))rect.setAttribute(key,value);
    shade.setAttribute('d',`M0 0H${width}V${height}H0Z M${x} ${y}h${w}v${h}h${-w}Z`);
  }
  function point(event){
    const matrix=svg.getScreenCTM();
    if(!matrix)return null;
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    return [Math.round(clamp(p.x,width)*UNITS/width),Math.round(clamp(p.y,height)*UNITS/height)];
  }
  svg.addEventListener('pointerdown',event=>{
    if(event.button!==0||pointer!==null)return;
    const at=point(event);if(!at)return;
    start=at;prior=region;pointer=event.pointerId;
    svg.setPointerCapture(pointer);
    region=reshape(at,at);paint();
  });
  svg.addEventListener('pointermove',event=>{
    if(event.pointerId!==pointer)return;
    const end=point(event);if(end){region=reshape(start,end);paint();}
  });
  svg.addEventListener('pointerup',event=>{
    if(event.pointerId!==pointer)return;
    const end=point(event);if(end)region=reshape(start,end);
    pointer=null;paint();
  });
  svg.addEventListener('pointercancel',event=>{
    if(event.pointerId!==pointer)return;
    pointer=null;region=prior;paint();
  });
  apply.addEventListener('click',()=>{
    form.houseCrop={source,region};
    summary.textContent='已选定识图范围。';
    panel.hidden=true;
  });
  panel.querySelector('[data-house-crop-clear]').addEventListener('click',()=>{
    delete form.houseCrop;region=undefined;
    summary.textContent='当前使用整页。';
    panel.hidden=true;paint();
  });
  panel.querySelector('[data-house-crop-close]').addEventListener('click',()=>{panel.hidden=true;});
  paint();
}

export function watchHouseCropSource(form){
  const reset=()=>{
    delete form.houseCrop;
    form.querySelector('[data-house-crop-panel]').hidden=true;
    form.querySelector('[data-house-crop-summary]').textContent='同页有多个平面时，请只框选其中一套完整平面。';
  };
  form.elements.fileId.addEventListener('change',reset);
  form.elements.page.addEventListener('input',reset);
}
