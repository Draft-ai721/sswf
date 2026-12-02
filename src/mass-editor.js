import {axonBaseHandles,axonFaces,axonProjection} from '../shared/space-planning.js';
import {footprintOf,moveBaseVertex} from '../shared/plan-geometry.js';
import {releaseGesture} from './canvas-gestures.js';

const directions={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
const handleSelector='[data-base-vertex]';

export function mountMassBase(svg,plan,program,camera,{commit,render,status}){
  let drag=null;
  const help=status.textContent;
  const spaceFor=handle=>plan.spaces.find(space=>space.id===handle.closest('[data-axon-base]').dataset.axonBase);

  function paint(space){
    const solid=svg.querySelector('[data-solid="'+space.id+'"]');
    solid.innerHTML=axonFaces(space,program,{interactive:true,selected:space.id,camera});
    svg.querySelector('[data-axon-base]').outerHTML=axonBaseHandles(space,camera);
  }

  svg.addEventListener('pointerdown',event=>{
    const handle=event.target.closest(handleSelector);
    if(!handle||drag||!event.isPrimary||event.button!==0||event.shiftKey)return;
    const space=spaceFor(handle),index=Number(handle.dataset.baseVertex);
    const inverse=svg.getScreenCTM().inverse(),project=axonProjection(camera);
    const [x,y]=project(0,0),[xx,xy]=project(1,0),[yx,yy]=project(0,1);
    const ax=xx-x,ay=xy-y,bx=yx-x,by=yy-y;
    event.preventDefault();
    event.stopImmediatePropagation();
    drag={
      id:event.pointerId,space,index,inverse,ax,ay,bx,by,det:ax*by-ay*bx,
      screen:new DOMPoint(event.clientX,event.clientY),
      cursor:new DOMPoint(event.clientX,event.clientY).matrixTransform(inverse),
      vertex:footprintOf(space)[index],next:space,valid:true
    };
    svg.dataset.gestureRoute=location.hash;
    svg.setPointerCapture(event.pointerId);
  },true);

  function preview(event){
    if(!drag.moved&&Math.hypot(event.clientX-drag.screen.x,event.clientY-drag.screen.y)<2)return;
    drag.moved=true;
    const {space,index,inverse,cursor,vertex,ax,ay,bx,by,det}=drag;
    const at=new DOMPoint(event.clientX,event.clientY).matrixTransform(inverse);
    const dx=at.x-cursor.x,dy=at.y-cursor.y;
    const point=[
      Math.max(0,Math.min(plan.width,vertex[0]+(dx*by-dy*bx)/det)),
      Math.max(0,Math.min(plan.depth,vertex[1]+(dy*ax-dx*ay)/det))
    ];
    try{
      drag.next=moveBaseVertex(space,index,point,plan);
      drag.valid=true;
      paint(drag.next);
      status.textContent=help;
    }catch(error){
      drag.valid=false;
      status.textContent=error.message+' 松开取消本次修改。';
    }
  }

  svg.addEventListener('pointermove',event=>{if(drag?.id===event.pointerId)preview(event)});
  function finish(cancel){
    if(!drag)return false;
    const {id,space,index,next,valid}=drag;
    drag=null;
    if(svg.hasPointerCapture(id))svg.releasePointerCapture(id);
    releaseGesture(svg,render);
    if(!cancel&&valid&&next!==space)commit(space,index,footprintOf(next)[index]);
    else render();
    return true;
  }
  svg.addEventListener('pointerup',event=>{
    if(drag?.id!==event.pointerId)return;
    preview(event);
    finish(false);
  });
  for(const type of ['pointercancel','lostpointercapture']){
    svg.addEventListener(type,event=>{if(drag?.id===event.pointerId)finish(true)});
  }
  svg.addEventListener('keydown',event=>{
    const handle=event.target.closest(handleSelector),direction=directions[event.key];
    if(!handle||!direction||drag||event.altKey||event.ctrlKey||event.metaKey)return;
    event.preventDefault();
    event.stopPropagation();
    const space=spaceFor(handle),index=Number(handle.dataset.baseVertex);
    const point=footprintOf(space)[index].map((value,axis)=>value+direction[axis]*(event.shiftKey?1:.1));
    try{
      const next=moveBaseVertex(space,index,point,plan);
      if(next===space)return;
      Promise.resolve(commit(space,index,point)).then(()=>{
        document.querySelector('[data-axon-base="'+space.id+'"] [data-base-vertex="'+index+'"]')?.focus();
      });
    }catch(error){status.textContent=error.message;}
  });
  return ()=>finish(true);
}
