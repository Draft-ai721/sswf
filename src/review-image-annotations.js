import {esc} from './materials.js';

export const canMarkDrawing = room => ['reviewer','peer'].includes(room.role);

export const drawingRegionToggle = room => canMarkDrawing(room)
  ? '<button type="button" class="btn secondary small" data-drawing-region aria-pressed="false">框选区域</button>' : '';

export function drawingPin(comment,index) {
  const {x,y,region}=comment.imagePoint;
  const regionStyle=region?'width:'+region.width*100+'%;height:'+region.height*100+'%':'';
  return `<button class="room-image-pin${region?' drawing-region':''}" data-action="room-locate" data-id="${esc(comment.id)}"
    aria-label="${esc(comment.text)}" style="left:${x*100}%;top:${y*100}%;${regionStyle}">${index+1}</button>`;
}

export function mountDrawingMarks(media,container,onMark,enabled=()=>true) {
  const toggle=container.querySelector('[data-drawing-region]');
  if(!toggle)return;
  const preview=document.createElement('span');
  preview.className='drawing-region-preview';
  preview.hidden=true;
  media.parentElement.append(preview);
  let start=null, enabledRegion=false;
  const bound=value=>Math.max(0,Math.min(value,1));
  function position(event) {
    const box=media.getBoundingClientRect();
    return {x:bound((event.clientX-box.left)/box.width),y:bound((event.clientY-box.top)/box.height)};
  }
  function rect(point) {
    return {x:Math.min(start.x,point.x),y:Math.min(start.y,point.y),
      region:{width:Math.abs(start.x-point.x),height:Math.abs(start.y-point.y)}};
  }
  function cancel() {start=null;preview.hidden=true;}
  toggle.onclick=()=>{
    enabledRegion=!enabledRegion;cancel();
    toggle.setAttribute('aria-pressed',String(enabledRegion));
    media.classList.toggle('drawing-region-active',enabledRegion);
  };
  media.onclick=event=>{if(!enabledRegion&&enabled())onMark(position(event));};
  media.onpointerdown=event=>{
    if(!enabledRegion||!enabled()||event.button!==0||!event.isPrimary)return;
    event.preventDefault();
    start={...position(event),id:event.pointerId};
    media.setPointerCapture(event.pointerId);
  };
  media.onpointermove=event=>{
    if(start?.id!==event.pointerId)return;
    const {x,y,region}=rect(position(event));
    Object.assign(preview.style,{left:x*100+'%',top:y*100+'%',width:region.width*100+'%',height:region.height*100+'%'});
    preview.hidden=false;
  };
  media.onpointerup=event=>{
    if(start?.id!==event.pointerId)return;
    const mark=rect(position(event));cancel();
    if(mark.region.width>=.005&&mark.region.height>=.005)onMark(mark);
  };
  media.onpointercancel=cancel;
  media.onlostpointercapture=cancel;
  return cancel;
}
