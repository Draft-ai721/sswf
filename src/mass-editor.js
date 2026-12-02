import {axonFaces,axonProjection} from '../shared/space-planning.js';
import {massSection,sculptMass} from '../shared/mass-geometry.js';
import {areaOf,outsidePlan} from '../shared/plan-geometry.js';
import {releaseGesture} from './canvas-gestures.js';

const axes={x:[1,0,0],y:[0,1,0],z:[0,0,1]};
const coordinates=value=>value.split(',').map(Number);

export function mountMassSculpt(svg,plan,program,camera,{select,commit,render,settings,toggleLock}) {
  const status=document.querySelector('#studio-sculpt-status');
  const axis=document.querySelector('#studio-sculpt-axis');
  const range=document.querySelector('#studio-sculpt-range');
  const step=document.querySelector('#studio-sculpt-step');
  let drag=null;
  const point=(event,transform)=>new DOMPoint(event.clientX,event.clientY).matrixTransform(transform);
  const getSpace=face=>plan.spaces.find(row=>row.id===face.dataset.sculpt);
  function transform(face,space,amount,direction,radius){
    const {locked,mirror}=settings(space.id);
    const mass=sculptMass(space,coordinates(face.dataset.sourcePoint),direction.map(v=>v*amount),radius,{locked,mirror});
    const candidate={...space,mass};
    if(outsidePlan(candidate,plan))throw Error('底边已到画布边界。');
    return candidate;
  }
  function paint(space){
    const group=svg.querySelector('[data-solid="'+space.id+'"]');
    group.innerHTML=axonFaces(space,program,{interactive:true,selected:space.id,camera,sculpt:true,...settings(space.id)});
  }
  svg.addEventListener('pointerdown',event=>{
    const face=event.target.closest('[data-sculpt]');
    if(!face||drag||!event.isPrimary||event.button!==0||event.shiftKey)return;
    const space=getSpace(face);
    if(face.dataset.cagePoint&&settings(space.id).lockMode){
      event.preventDefault();event.stopImmediatePropagation();toggleLock(space.id,Number(face.dataset.cagePoint));render();return;
    }
    const direction=axes[axis.value]||coordinates(face.dataset.massAxis);
    const project=axonProjection(camera);
    const start=project(0,0,0), end=project(...direction);
    const vx=end[0]-start[0],vy=end[1]-start[1];
    if(vx*vx+vy*vy<.01){status.textContent='旋转视角后再沿这个方向拖动。';return}
    event.preventDefault();event.stopImmediatePropagation();
    const screen=svg.getScreenCTM().inverse();
    drag={id:event.pointerId,space,face,direction,vx,vy,start:point(event,screen),screen,radius:Number(range.value),candidate:null,dirty:false};
    svg.dataset.gestureRoute=location.hash;
    svg.setPointerCapture(event.pointerId);
    select(space.id);
    status.textContent='拖动中 · 影响范围 '+drag.radius.toFixed(2);
  },true);
  svg.addEventListener('pointermove',event=>{
    if(drag?.id!==event.pointerId)return;
    const {space,face,start,screen,vx,vy,direction,radius}=drag;
    const cursor=point(event,screen);
    const amount=((cursor.x-start.x)*vx+(cursor.y-start.y)*vy)/(vx*vx+vy*vy);
    if(Math.abs(amount)<.015&&!drag.dirty)return;
    try{
      const next=transform(face,space,amount,direction,radius);
      drag.candidate=next.mass||null;drag.dirty=true;
      paint(next);
      status.textContent='位移 '+amount.toFixed(2)+' m · 底面 '+areaOf(next).toFixed(2)+' ㎡';
    }catch(error){status.textContent=error.message;}
  });
  function complete(cancel){
    if(!drag)return false;
    const {space,candidate,dirty}=drag;drag=null;
    releaseGesture(svg,render);
    if(!cancel&&dirty)commit(space,candidate);
    else render();
    return true;
  }
  svg.addEventListener('pointerup',event=>{if(drag?.id===event.pointerId)complete(false)});
  svg.addEventListener('pointercancel',event=>{if(drag?.id===event.pointerId)complete(true)});
  svg.addEventListener('lostpointercapture',event=>{if(drag?.id===event.pointerId)complete(true)});
  svg.addEventListener('keydown',event=>{
    const face=event.target.closest('[data-sculpt]');
    if(!face||!['ArrowUp','ArrowDown','Enter'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const space=getSpace(face),direction=axes[axis.value]||coordinates(face.dataset.massAxis);
    if(event.key==='Enter'){
      if(face.dataset.cagePoint){toggleLock(space.id,Number(face.dataset.cagePoint));render()}
      return;
    }
    try{
      const meters=Number(step.value)||.1;
      const result=transform(face,space,event.key==='ArrowUp'?meters:-meters,direction,Number(range.value));
      select(space.id);commit(space,result.mass||null);
    }catch(error){status.textContent=error.message;}
  });
  return ()=>complete(true);
}

export function mountMassSection(panel,space) {
  if(!panel||!space)return;
  const output=panel.querySelector('[data-sculpt-section-view]');
  function draw(){
    const axis=panel.querySelector('[data-sculpt-section-axis]').value;
    const percentage=Number(panel.querySelector('[data-sculpt-section-position]').value);
    const {segments,cut}=massSection(space,axis,percentage/100);
    if(!segments.length){output.textContent='剖切位置没有穿过体块。';return}
    const points=segments.flat(),xs=points.map(row=>row[0]),ys=points.map(row=>-row[1]);
    const x=Math.min(...xs), y=Math.min(...ys),width=Math.max(...xs)-x,height=Math.max(...ys)-y;
    output.innerHTML=`<svg viewBox="${[x-.55,y-.55,width+1.1,height+1.1].join(' ')}" role="img" aria-label="概念体块剖面">
      ${segments.map(([a,b])=>`<line x1="${a[0]}" y1="${-a[1]}" x2="${b[0]}" y2="${-b[1]}" stroke="#325e77" vector-effect="non-scaling-stroke" stroke-width="1.75"/>`).join('')}
      </svg><small>${axis.toUpperCase()} = ${cut.toFixed(2)} m · ${percentage}%</small>`;
  }
  panel.addEventListener('input',draw);
  panel.addEventListener('toggle',()=>{if(panel.open)draw()});
}
