import {esc} from './materials.js';
import {reviewEndpoint} from './classroom-links.js';
import {readRequirementPage} from './studio-pdf.js';

const eligible=file=>['pdf','png','jpg'].includes(file.type);
export const hasReviewDrawing=files=>files.some(eligible);

export function drawingCompareFields(room){
 return `<div id="review-drawing-compare">
 <div class="drawing-compare-controls">
   <label>对照版本<select data-other-version>${[...room.versions].reverse().filter(v=>v.id!==room.version.id)
     .map(v=>`<option value="${esc(v.id)}">V${v.number} · ${esc(v.label)}</option>`).join('')}</select></label>
   <label>同步缩放<select data-compare-zoom><option value="1">适宽</option><option value="1.5">150%</option><option value="2">200%</option></select></label>
   <label><input type="checkbox" data-compare-overlay disabled>确认比例和方向一致后叠图</label>
 </div>
 <div class="drawing-compare-grid">${[['原版','other'],['当前版','current']].map(([label,id])=>
   `<section data-compare-side="${id}"><h3>${label}</h3><div class="drawing-compare-controls">
     <label>图纸<select data-compare-file></select></label><label>页码<input type="number" min="1" value="1" data-compare-page></label>
   </div><div class="drawing-compare-scroll"><div data-compare-picture></div></div></section>`).join('')}</div>
 <div class="drawing-compare-scroll" data-overlay-scroll hidden><div class="drawing-overlay" data-overlay-picture></div></div>
 <p data-compare-status role="status"></p></div>`;
}

export function mountDrawingCompare(root,room,readVersion,activeFile,activePage){
 const status=root.querySelector('[data-compare-status]'),version=root.querySelector('[data-other-version]'),
       zoom=root.querySelector('[data-compare-zoom]'),overlay=root.querySelector('[data-compare-overlay]');
 const wrap=root.querySelector('[data-overlay-scroll]'),blend=root.querySelector('[data-overlay-picture]');
 const sides=Object.fromEntries([...root.querySelectorAll('[data-compare-side]')].map(section=>[section.dataset.compareSide,{
   select:section.querySelector('[data-compare-file]'),page:section.querySelector('[data-compare-page]'),
   picture:section.querySelector('[data-compare-picture]'),scroll:section.querySelector('.drawing-compare-scroll')
 }]));
 let stamp=0,loaded=false;
 const fileOf=side=>side.version?.snapshot.files.find(f=>f.id===side.select.value);
 function assign(side,value,preferred=''){
   side.version=value;
   side.select.replaceChildren(...value.snapshot.files.filter(eligible).map(f=>new Option(f.name,f.id)));
   if(preferred&&side.select.querySelector('option[value="'+CSS.escape(preferred)+'"]'))side.select.value=preferred;
   side.page.disabled=fileOf(side)?.type!=='pdf';
   side.page.value='1';
 }
 function setLayout(){
   const width=Number(zoom.value)*100+'%';
   for(const side of Object.values(sides))side.picture.style.width=width;
   blend.style.width=width;wrap.hidden=!overlay.checked;
   for(const side of Object.values(sides))side.scroll.hidden=overlay.checked;
 }
 async function picture(side){
   const file=fileOf(side);
   if(!file)return null;
   const url=reviewEndpoint(room.id)+'/versions/'+side.version.id+'/files/'+file.id;
   const img=new Image();img.alt=file.name;
   if(file.type==='pdf'){
     const page=Number(side.page.value);
     if(!Number.isInteger(page)||page<1)throw Error('请输入有效的图纸页码。');
     const {canvas}=await readRequirementPage(url,page);
     img.src=canvas.toDataURL('image/png');
   }else img.src=url;
   await img.decode();
   return img;
 }
 async function redraw(){
   const ticket=++stamp;overlay.disabled=true;overlay.checked=false;loaded=false;setLayout();
   status.textContent='读取所选图纸…';for(const side of Object.values(sides))side.picture.replaceChildren();
   try{
     const [before,after]=await Promise.all([picture(sides.other),picture(sides.current)]);
     if(ticket!==stamp||!root.isConnected)return;
     if(!before||!after){status.textContent='所选版本缺少 PDF 或图片，请选择其他版本。';return}
     sides.other.picture.replaceChildren(before);sides.current.picture.replaceChildren(after);
     blend.replaceChildren(before.cloneNode(),after.cloneNode());
     loaded=true;
     const a=before.naturalWidth/before.naturalHeight,b=after.naturalWidth/after.naturalHeight;
     overlay.disabled=Math.abs(a/b-1)>.01;
     status.textContent=overlay.disabled?'页面长宽比不同，已保留并排查看。':'可并排查看。核对页面方向和比例后可叠图。';
   }catch(error){if(ticket===stamp&&root.isConnected)status.textContent=error.message}
 }
 async function loadOther(){
   const id=version.value,ticket=++stamp;
   status.textContent='读取对照版本…';overlay.checked=false;overlay.disabled=true;setLayout();
   sides.other.picture.replaceChildren();
   try{
     const prior=await readVersion(id);
     if(ticket!==stamp||!root.isConnected)return;
     const name=fileOf(sides.current)?.name;
     assign(sides.other,prior,prior.snapshot.files.find(f=>eligible(f)&&f.name===name)?.id);
     await redraw();
   }catch(error){if(ticket===stamp&&root.isConnected)status.textContent=error.message}
 }
 assign(sides.current,room.version,activeFile);
 sides.current.page.value=String(activePage||1);
 version.onchange=loadOther;zoom.onchange=setLayout;overlay.onchange=setLayout;
 for(const [key,side] of Object.entries(sides)){
   side.select.onchange=()=>{side.page.value='1';side.page.disabled=fileOf(side)?.type!=='pdf';redraw()};
   side.page.onchange=redraw;
   side.scroll.onscroll=()=>{
     if(!loaded||overlay.checked)return;
     const other=sides[key==='current'?'other':'current'].scroll;
     if(Math.abs(other.scrollLeft-side.scroll.scrollLeft)>1)other.scrollLeft=side.scroll.scrollLeft;
     if(Math.abs(other.scrollTop-side.scroll.scrollTop)>1)other.scrollTop=side.scroll.scrollTop;
   };
 }
 loadOther();
}
