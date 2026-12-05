import {esc} from './materials.js';
import {reviewEndpoint} from './classroom-links.js';
import {readRequirementPage} from './studio-pdf.js';
import {currentHouseCrop,houseCropFields} from './house-drawing-crop.js';

export const houseEndpoint=room=>reviewEndpoint(room.id)+'/versions/'+room.version.id+'/house-plan';

export function houseSetupFields(room,selected,pdfPage,status){
  const files=room.version.snapshot.files.filter(file=>['pdf','jpg','png'].includes(file.type));
  const source=files.find(file=>file.id===selected)||files[0];
  const configured=status.configured&&status.authorized&&(status.supportsVision||status.houseAiModel);
  const deepseekSite=status.authorized&&status.connectionType==='site'&&status.provider==='deepseek';
  return `${source?`<form id="room-house-ai-form" class="submission-fields" data-version="${esc(room.version.id)}" data-ai-enabled="${Boolean(configured)}" data-trace-assist="${Boolean(deepseekSite)}" data-furniture-enabled="${Boolean(configured||deepseekSite)}">
    <label>本版户型图<select name="fileId" required>${files.map(file=>`<option value="${esc(file.id)}" ${file.id===source.id?'selected':''}>
      ${esc(file.name)}</option>`).join('')}</select></label>
    ${status.houseAiModel?`<label>识图模型<select name="provider">
      ${status.supportsVision?`<option value="site">${esc(status.providerLabel)} · ${esc(status.model)}</option>`:''}
      <option value="openai">OpenAI · ${esc(status.houseAiModel)}</option>
    </select><small>所选图纸将交给选中的模型识别。</small></label>`:''}
    <label>PDF 页码<input name="page" type="number" min="1" max="2000" value="${source.id===selected&&source.type==='pdf'?pdfPage:1}" required>
      <small>图片直接读原图。PDF 请选择包含目标户型的页。没有标注尺寸也可以先生成估算稿。</small></label>
    ${houseCropFields()}
    <label>已知尺寸或层高（选填）<textarea name="reference" rows="2" maxlength="700" placeholder="例如，客厅开间 4200 毫米，层高 2800 毫米"></textarea></label>
    <div class="row">
      <button class="btn primary" type="button" data-action="room-house-trace">读取图纸并核对墙线</button>
      ${deepseekSite?'<button class="btn secondary" type="button" data-action="room-house-pipeline">读取图纸 · 可用 AI 辅助</button>':''}
      ${configured?'<button class="btn secondary" type="submit">用站点 AI 生成预览</button>':''}
    </div>${deepseekSite?'<small>矢量 PDF 优先按原始坐标定位墙线。扫描图或矢量线不足时，AI 辅助由 Flash 读图、Pro 整理，每步计一次调用。</small>':''}
    <output aria-live="polite"></output>
  </form>`:'<p>可在修订版中提交户型图片或 PDF。</p>'}
  <details ${!source||!configured?'open':''}><summary>导入已有 HouseSpec</summary>
    <form id="room-house-import-form" class="submission-fields" data-version="${esc(room.version.id)}">
      <label>选择户型数据<input type="file" name="spec" accept=".json,application/json" required>
        <small>可导入 house-plan-designer 生成的 HouseSpec JSON，限 180 KB。</small></label>
      <button type="submit" class="btn secondary">预览户型数据</button><output aria-live="polite"></output>
    </form>
  </details>`;
}

export async function houseDraftFromForm(form,room,etag,api){
  const output=form.querySelector('output');
  const data=new FormData(form);
  if(form.id==='room-house-import-form'){
    const file=data.get('spec');
    if(!file?.size||file.size>180*1024||!/\.json$/i.test(file.name))throw Error('请选择不超过 180 KB 的 HouseSpec JSON。');
    let spec;
    try{spec=JSON.parse((await file.text()).replace(/^\uFEFF/,''));}
    catch{throw Error('无法读取 HouseSpec JSON，请检查文件。');}
    if(!form.isConnected)return null;
    const response=await api(houseEndpoint(room)+'/draft',{method:'POST',body:JSON.stringify({spec})});
    return response.draft;
  }
  if(form.dataset.aiEnabled!=='true')throw Error('请选择读取图纸并核对墙线。');
  const file=room.version.snapshot.files.find(file=>file.id===data.get('fileId'));
  if(!file)throw Error('请选择此提交版本的户型图。');
  const page=file.type==='pdf'?Number(data.get('page')):1;
  const reference=String(data.get('reference')||'').trim();
  const crop=currentHouseCrop(form,file,page);
  let pageImage;
  if(crop){
    output.textContent='正在读取框选区域…';
    const {drawingImage,readHouseDrawingCanvas}=await import('./review-house-drawing.js');
    const url=reviewEndpoint(room.id)+'/versions/'+room.version.id+'/files/'+file.id;
    const {canvas}=await readHouseDrawingCanvas({file,page,url,crop});
    pageImage=drawingImage(canvas);
  }else if(file.type==='pdf'){
    output.textContent='正在读取所选 PDF 页…';
    const url=reviewEndpoint(room.id)+'/versions/'+room.version.id+'/files/'+file.id;
    const {canvas}=await readRequirementPage(url,page,{maxEdge:2400,maxScale:5});
    pageImage=canvas.toDataURL('image/png');
    for(const quality of [.95,.87,.78,.68]){
      if(pageImage.length<=850000)break;
      pageImage=canvas.toDataURL('image/jpeg',quality);
    }
    if(pageImage.length>850000)throw Error('这一页图像内容过多。请裁出包含完整户型的区域，再作为图片提交。');
  }
  if(!form.isConnected)return null;
  const provider=data.get('provider')==='openai'?'openai':undefined;
  const scope=JSON.stringify([file.id,page,reference,provider,crop]);
  if(form.houseScope!==scope){form.houseScope=scope;form.houseRequest=crypto.randomUUID();}
  output.textContent='AI 正在识别墙体、门窗和房间…';
  try{
    const {run}=await api('/api/ai/generate',{method:'POST',headers:{'If-Match':etag},body:JSON.stringify({
      kind:'house-plan',requestId:form.houseRequest,projectId:'final-'+room.id,finalRoomId:room.id,
      submissionVersionId:room.version.id,houseSource:{fileId:file.id,page,reference,pageImage,provider,crop}
    })});
    if(run.status==='running')throw Error('生成仍在处理，稍后再次检查。');
    if(run.status!=='succeeded'){form.houseRequest=crypto.randomUUID();throw Error(run.error||'生成未完成，请重试。');}
    return aiHouseDraftSummary(run);
  }catch(error){
    if(error.status&&error.status!==409)form.houseRequest=crypto.randomUUID();
    throw error;
  }
}

export function aiHouseDraftSummary(run){
  const {spec,notes,scaleEstimated,heightEstimated}=run.output;
  return {id:run.id,name:spec.name,floors:spec.floors?.length||1,notes,scaleEstimated,heightEstimated,
    source:{kind:'ai',...run.houseSource,model:run.model}};
}

const frame=(url,name)=>`<iframe class="house-plan-frame" title="${esc(name)}" src="${esc(url)}"
  sandbox="allow-scripts allow-downloads" referrerpolicy="no-referrer"></iframe>`;

function houseSourceMarkup(room,house){
  if(house.source.kind==='imported')return '<p>作者导入的 HouseSpec。</p>';
  const source=house.source,href=reviewEndpoint(room.id)+'/versions/'+room.version.id+'/files/'+source.fileId+
    (source.type==='pdf'?'#page='+source.page:'');
  return `<p>${source.kind==='trace'?'作者核对图纸墙线后生成':'AI 根据本版图纸生成'}${source.model?' · '+esc(source.model):''} · <a href="${esc(href)}" target="_blank" rel="noopener">${esc(source.filename)}
    ${source.type==='pdf'?' · 第 '+source.page+' 页':''}</a>${source.crop?' · 已框选图纸区域':''}${source.reference?' · '+esc(source.reference):''}</p>`;
}

function checks(house){
  const items=[...(house.scaleEstimated?['比例来自图面估读，需核对尺寸。']:[]),
    ...(house.heightEstimated?['层高采用估值。']:[]),...house.notes];
  return items.length?`<details><summary>待核对事项</summary><ul>${items.map(item=>`<li>${esc(item)}</li>`).join('')}</ul></details>`:'';
}

export function draftHouseMarkup(room,draft){
  return `<div class="review-house-plan" data-house-preview>${houseSourceMarkup(room,draft)}${checks(draft)}
    ${frame(houseEndpoint(room)+'/view?draft='+encodeURIComponent(draft.id),draft.name)}
    <form id="room-house-publish-form" class="modal-actions" data-version="${esc(room.version.id)}">
      <input type="hidden" name="draftId" value="${esc(draft.id)}">
      <button type="button" class="btn secondary" data-action="room-house-setup">重新选择</button>
      <button class="btn primary" type="submit">确认并挂载到 V${room.version.number}</button>
      <output aria-live="polite"></output>
    </form></div>`;
}

export function finalHouseMarkup(room,canComment){
  const house=room.housePlan,base=houseEndpoint(room);
  return `<section class="review-house-plan" data-review-house>
    <div class="row between"><h2>${esc(house.name)}</h2><div class="row">
      <a class="btn secondary" href="${base}/view" target="_blank" rel="noopener">单独打开</a>
      <a class="btn secondary" href="${base}/download" download>下载独立设计器</a></div></div>
    <p>V${room.version.number} · ${house.floors} 层 · 页面内的调整仅用于查看。</p>
    ${houseSourceMarkup(room,house)}${checks(house)}
    ${frame(base+'/view',house.name)}
    ${canComment?'<button class="btn text" type="button" data-action="room-comment" data-id="house-plan">对户型设计器添加意见</button>':''}
  </section>`;
}
