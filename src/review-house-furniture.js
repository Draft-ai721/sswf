import {HOUSE_FURNITURE_LABELS} from './shared/house-furniture.js';

export function furnitureReviewMarkup(enabled){
  return enabled?`<section class="house-furniture-review">
    <small data-furniture-status aria-live="polite">识别家具会把当前底图交给识图模型，计一次 AI 调用。</small>
    <div data-furniture-options hidden>
      <div class="house-drawing-tools">
        <button type="button" class="btn secondary" data-furniture-all>全选候选</button>
        <label>所选家具角度（度） <input type="number" step="1" min="0" max="359" data-furniture-angle disabled></label>
      </div>
      <ol class="house-furniture-list" data-furniture-items></ol>
      <small data-furniture-hint>在图上拖动可调位置。列表中的定位按钮也可用方向键微调。勾选后随户型预览导入。</small>
      <ul data-furniture-notes hidden></ul>
    </div>
  </section>`:'';
}

export function mountFurnitureReview(form,trace,{svg,at,activate,editing,load}){
  const action=form.querySelector('[data-furniture-read]');
  if(!action)return {paint(){},confirmed:()=>[]};
  const status=form.querySelector('[data-furniture-status]');
  const panel=form.querySelector('[data-furniture-options]');
  const list=form.querySelector('[data-furniture-items]');
  const angle=form.querySelector('[data-furniture-angle]');
  const all=form.querySelector('[data-furniture-all]');
  const tool=form.querySelector('[data-trace-tool=furniture]');
  const overlay=svg.querySelector('[data-furniture-layer]');
  const labelSize=Math.max(16,trace.width*.03);
  let candidates=[],selected=-1,drag=null,requestId=null;
  const checked=new Set();
  const round=n=>Math.round(n*10)/10;
  const keepInside=([x,y])=>[round(Math.max(0,Math.min(trace.width,x))),round(Math.max(0,Math.min(trace.height,y)))];
  const confirmed=()=>candidates.filter((_,index)=>checked.has(index));
  function paint(){
    overlay.classList.toggle('is-editing',editing());
    overlay.innerHTML=candidates.map(({at:[x,y],size:[w,h],rot},index)=>{
      const classes=['trace-furniture',index===selected&&editing()?'selected':'',checked.has(index)?'confirmed':''].join(' ');
      return `<g class="${classes}" data-furniture-candidate="${index}" transform="translate(${x} ${y})">
        <g transform="rotate(${rot})"><rect x="${-w/2}" y="${-h/2}" width="${w}" height="${h}" rx="2"></rect>
          <path d="M ${-w/4} ${-h/2} L 0 ${-h/2+Math.min(w,h)*.25} L ${w/4} ${-h/2}"></path></g>
        <text dominant-baseline="central" text-anchor="middle" font-size="${labelSize}">${index+1}</text></g>`;
    }).join('');
  }
  function update(){
    paint();
    const picked=candidates[selected];
    angle.disabled=!picked;
    angle.value=picked?String(Math.round(picked.rot)%360):'';
    const allChecked=checked.size===candidates.length;
    all.textContent=allChecked?'取消全选':'全选候选';
    status.textContent=`识别到 ${candidates.length} 件家具候选，已勾选 ${checked.size} 件。`;
    for(const row of list.querySelectorAll('[data-furniture-row]')){
      const index=Number(row.dataset.furnitureRow);
      row.querySelector('input').checked=checked.has(index);
      row.querySelector('button').setAttribute('aria-pressed',String(index===selected));
    }
  }
  action.addEventListener('click',async()=>{
    if(action.disabled)return;
    action.disabled=true;
    const actions=[...form.querySelectorAll('[type=submit], [data-action=room-house-trace-assist]')].filter(button=>!button.disabled);
    for(const button of actions)button.disabled=true;
    requestId??=crypto.randomUUID();
    status.textContent='正在识别底图上的家具…';
    try{
      const run=await load(requestId);
      if(!run||!form.isConnected)return;
      if(run.status==='running'){status.textContent='仍在识别，稍后可再点一次查看结果。';return;}
      if(run.status!=='succeeded'){requestId=null;throw Error(run.error||'识别未完成，请重试。');}
      const {width,height,furniture,notes}=run.output;
      if(width!==trace.width||height!==trace.height||!Array.isArray(furniture))throw Error('家具识别结果与底图尺寸不一致。');
      candidates=furniture;
      requestId=null;
      const noteList=form.querySelector('[data-furniture-notes]');
      noteList.replaceChildren(...notes.map(note=>{
        const row=document.createElement('li');row.textContent=note;return row;
      }));
      noteList.hidden=!notes.length;
      panel.hidden=!candidates.length&&!notes.length;
      angle.parentElement.hidden=!candidates.length;
      all.hidden=!candidates.length;
      list.hidden=!candidates.length;
      panel.querySelector('[data-furniture-hint]').hidden=!candidates.length;
      if(!candidates.length){status.textContent='本次没有识别到可核对的家具。';return;}
      list.innerHTML=candidates.map(({key},index)=>`<li data-furniture-row="${index}">
        <button type="button" class="btn text" data-furniture-locate="${index}" aria-pressed="false">${index+1}. ${HOUSE_FURNITURE_LABELS[key]}</button>
        <label><input type="checkbox" data-furniture-include="${index}" aria-label="导入第 ${index+1} 件家具">导入</label></li>`).join('');
      tool.hidden=false;
      action.hidden=true;
      activate();
      update();
    }catch(error){
      if(error.status)requestId=null;
      if(form.isConnected)status.textContent=error.message;
    }finally{
      action.disabled=false;
      for(const button of actions)button.disabled=false;
    }
  });
  list.addEventListener('click',event=>{
    const button=event.target.closest('[data-furniture-locate]');
    if(!button)return;
    selected=Number(button.dataset.furnitureLocate);
    activate();update();
  });
  list.addEventListener('keydown',event=>{
    const button=event.target.closest('[data-furniture-locate]');
    if(!button)return;
    const shift={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(!shift)return;
    event.preventDefault();
    selected=Number(button.dataset.furnitureLocate);
    const item=candidates[selected],step=event.shiftKey?10:1;
    item.at=keepInside(item.at.map((n,index)=>n+shift[index]*step));
    activate();update();
  });
  list.addEventListener('change',event=>{
    const input=event.target.closest('[data-furniture-include]');
    if(!input)return;
    const index=Number(input.dataset.furnitureInclude);
    if(input.checked)checked.add(index);else checked.delete(index);
    update();
  });
  all.addEventListener('click',()=>{
    if(checked.size===candidates.length)checked.clear();else candidates.forEach((_,index)=>checked.add(index));
    update();
  });
  angle.addEventListener('change',()=>{
    if(selected<0)return;
    const value=angle.valueAsNumber;
    if(Number.isFinite(value))candidates[selected].rot=((Math.round(value)%360)+360)%360;
    update();
  });
  angle.addEventListener('keydown',event=>{
    if(event.key!=='Enter')return;
    event.preventDefault();
    angle.blur();
  });
  svg.addEventListener('pointerdown',event=>{
    if(!editing()||event.button!==0||drag)return;
    const target=event.target.closest('[data-furniture-candidate]'),start=at(event);
    if(!target||!start)return;
    selected=Number(target.dataset.furnitureCandidate);
    drag={pointerId:event.pointerId,start,original:candidates[selected].at.slice(),index:selected};
    svg.setPointerCapture(event.pointerId);
    update();
  });
  svg.addEventListener('pointermove',event=>{
    if(drag?.pointerId!==event.pointerId)return;
    const point=at(event);
    if(!point)return;
    candidates[drag.index].at=keepInside(drag.original.map((n,index)=>n+point[index]-drag.start[index]));
    paint();
  });
  const stop=(event,cancel)=>{
    if(drag?.pointerId!==event.pointerId)return;
    if(cancel)candidates[drag.index].at=drag.original;
    drag=null;update();
  };
  svg.addEventListener('pointerup',event=>stop(event,false));
  svg.addEventListener('pointercancel',event=>stop(event,true));
  return {paint,confirmed};
}
