import {esc} from './materials.js';

const isRecord=entry=>entry.role==='notice';

// Preserve the first requirement and the latest conversation before allocating slots to canvas records.
export function retainStudioHistory(rows,limit=80){
  if(limit<=0)return [];
  if(rows.length<=limit)return rows;
  const dialogue=rows.filter(entry=>!isRecord(entry));
  const first=dialogue.find(entry=>entry.role==='user');
  const essentials=[...(first?[first]:[]),...dialogue.filter(row=>row!==first&&row.favorite).slice(-20)].slice(0,limit);
  const dialogueSlots=limit-essentials.length;
  const recent=dialogue.filter(row=>!essentials.includes(row));
  const selected=new Set([...essentials,...(dialogueSlots?recent.slice(-dialogueSlots):[])]);
  const slots=limit-selected.size;
  if(slots>0)rows.filter(isRecord).slice(-slots).forEach(entry=>selected.add(entry));
  return rows.filter(entry=>selected.has(entry));
}

export function studioHistoryMarkup(rows,expanded){
  const first=rows.find(entry=>entry.role==='user');
  const message=entry=>`<article class="studio-message ${esc(entry.role)}" data-source="${esc(entry.source)}" data-history-entry data-favorite="${entry.favorite===true}"${entry===first?' data-first-requirement tabindex="-1"':''}>
    <small>${entry.role==='user'?'你':entry.role==='notice'?'画布记录':entry.source==='model'?'AI 建议':'助手'}</small>
    <p>${esc(entry.text)}</p>${entry.role==='user'?`<button type="button" data-action="studio-favorite" data-id="${esc(entry.id)}" aria-pressed="${entry.favorite===true}">${entry.favorite?'取消收藏':'收藏要求'}</button>`:''}${entry.runId?`<button data-action="studio-run" data-id="${esc(entry.runId)}">原始依据与操作 ↗</button>`:''}</article>`;
  const blocks=[];
  let group='intro', records=[];
  const flush=()=>{
    if(!records.length)return;
    blocks.push(`<details class="studio-canvas-history" data-canvas-history="${esc(group)}"${expanded.has(group)?' open':''}>
      <summary>画布记录 <span>${records.length} 条</span></summary>${records.map(message).join('')}</details>`);
    records=[];
  };
  for(const entry of rows){
    if(isRecord(entry))records.push(entry);
    else{flush();blocks.push(message(entry));group=entry.id}
  }
  flush();
  return blocks.join('');
}

export function restoreStudioScroll(log,scroll){
  if(log)log.scrollTop=scroll?.follow===false?scroll.top:log.scrollHeight;
}

export function searchStudioHistory(log,query,favorites){
 const search=query.trim().toLowerCase();
 for(const entry of log.querySelectorAll('[data-history-entry]')){
   entry.hidden=Boolean(search&&!entry.querySelector('p').textContent.toLowerCase().includes(search)||favorites&&entry.dataset.favorite!=='true');
 }
 for(const group of log.querySelectorAll('[data-canvas-history]')){
   group.hidden=!group.querySelector('[data-history-entry]:not([hidden])');
   if(search&&!group.hidden)group.open=true;
 }
 const empty=log.querySelector('[data-history-empty]');
 if(empty)empty.hidden=!search&&!favorites||Boolean(log.querySelector('[data-history-entry]:not([hidden])'));
}
