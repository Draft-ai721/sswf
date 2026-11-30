import {esc} from './materials.js';

export function courseTemplateEditor(){
 return `<section class="panel course-template-panel"><h2>课程模板</h2>
 <p>发布后可分享任务链接。每份作品仍按评阅邀请授权。</p>
 <form id="course-template-form" class="submission-fields">
   <label>任务名称<input name="name" maxlength="100" required></label>
   <label>任务说明<textarea name="brief" maxlength="3000" rows="3" required></textarea></label>
   <label>材料要求<input name="materials" maxlength="1200"></label>
   <label>截止日期<input name="deadline" type="date"></label>
   <label><span><input name="rubric" type="checkbox" checked> 使用建筑设计三项量规</span></label>
   <button class="btn primary" type="submit">发布课程模板</button>
 </form><div data-owned-templates aria-live="polite"></div></section>`;
}

export async function mountTemplateEditor(api){
 const root=document.querySelector('[data-owned-templates]');
 if(!root)return;
 try{
   const result=await api('/api/course-templates');
   if(!root.isConnected)return;
   const links=result.templates.map(template=>{
     const url=location.origin+'/#/final-new/'+template.id;
     return `<div class="course-template-row"><p><a href="${esc(url)}">${esc(template.name)} ↗</a></p>
       <label>任务链接<input readonly value="${esc(url)}"></label></div>`;
   });
   root.innerHTML=links.join('')||'<p>还没有已发布的模板。</p>';
 }catch(error){if(root.isConnected)root.textContent=error.message}
}

export async function mountSubmissionTemplate(form,id,api){
 if(!form||!id)return;
 const container=form.querySelector('[data-course-template]'),submit=form.querySelector('[type=submit]');
 submit.disabled=true;container.hidden=false;container.textContent='读取课程任务…';
 try{
   const {template}=await api('/api/course-templates/'+encodeURIComponent(id));
   if(!form.isConnected)return;
   form.elements.courseTemplateId.value=template.id;
   container.innerHTML=`<h2>${esc(template.name)}</h2><p>${esc(template.brief)}</p>
     ${template.materials?`<p>材料要求 · ${esc(template.materials)}</p>`:''}
     ${template.deadline?`<p>截止日期 · ${esc(template.deadline)}</p>`:''}<p>提交后会邀请 ${esc(template.reviewer)} 评阅。</p>`;
   submit.disabled=false;
 }catch(error){if(form.isConnected)container.textContent=error.message}
}
