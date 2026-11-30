export const finalMaterialSpecs='SKP、PDF、JPG、PNG · 最多 3 份，每份 20 MB';
export const finalNextStep='提交后可单独请求 AI 点评，或邀请老师评阅。';

export function finalImportFields(){
 return `<input type="hidden" name="source">
 <details class="final-import"><summary>从我的草稿导入</summary>
   <p>导入选定阶段版本中的平面和体块。</p>
   <div class="final-import-options" hidden>
     <label>项目<select data-import-project></select></label>
     <label>阶段版本<select data-import-version></select></label>
     <label>方案<select data-import-option></select></label>
     <button type="button" class="btn secondary" data-import-use>选用这个方案</button>
   </div>
   <div data-import-capture hidden>
     <p>把当前草稿保存成一个固定阶段版本后即可导入。</p>
     <label>当前方案<select data-current-option></select></label>
     <button type="button" class="btn secondary" data-import-save>保存为阶段版本并选用</button>
   </div>
   <p data-import-empty hidden>还没有可导入的方案。<a href="#/projects">前往我的草稿</a></p>
   <p data-import-status role="status"></p>
   <button type="button" class="btn text" data-import-clear hidden>改为上传文件</button>
 </details>`;
}

export function mountFinalImport(form,getProjects,capture){
 if(!form)return;
 const field=selector=>form.querySelector(selector),source=form.elements.source,files=form.elements.files;
 const projects=field('[data-import-project]'),versions=field('[data-import-version]'),
       options=field('[data-import-option]'),current=field('[data-current-option]'),
       message=field('[data-import-status]'),clear=field('[data-import-clear]'),save=field('[data-import-save]');
 const renderOptions=(select,rows)=>select.replaceChildren(...rows.map(([id,label])=>new Option(label,id)));
 const validPlans=optionList=>(optionList||[]).filter(option=>option.plan);
 const privateProjects=()=>getProjects().filter(row=>!row.demo&&(validPlans(row.workflow?.options).length||
   row.versions.some(version=>validPlans(version.snapshot.workflow?.options).length)));
 const project=()=>privateProjects().find(row=>row.id===projects.value);
 const saved=(p)=>[...(p?.versions||[])].reverse().filter(v=>validPlans(v.snapshot.workflow?.options).length);
 function updateOptions(){
   const version=saved(project()).find(row=>row.id===versions.value);
   renderOptions(options,validPlans(version?.snapshot.workflow?.options).map(row=>[row.id,row.title]));
   field('[data-import-use]').hidden=!version;
   versions.closest('label').hidden=!version;options.closest('label').hidden=!version;
 }
 function updateVersions(){
   const p=project();
   renderOptions(versions,saved(p).map(row=>[row.id,'V'+row.number+' · '+row.label]));
   renderOptions(current,validPlans(p?.workflow?.options).map(row=>[row.id,row.title]));
   field('[data-import-capture]').hidden=!current.options.length||saved(p).length>0;
   updateOptions();
 }
 function updateProjects(){
   const rows=privateProjects();
   renderOptions(projects,rows.map(row=>[row.id,row.name]));
   field('.final-import-options').hidden=!rows.length;
   field('[data-import-empty]').hidden=!!rows.length;
   updateVersions();
 }
 function choose(projectId,versionId,optionId){
   if(!project()||!versionId||!optionId)return;
   source.value=JSON.stringify([projectId,versionId,optionId]);
   files.value='';files.disabled=true;clear.hidden=false;
   message.textContent='已选用 '+project().name+' · '+versions.selectedOptions[0].text+' · '+options.selectedOptions[0].text;
 }
 clear.onclick=()=>{source.value='';files.disabled=false;clear.hidden=true;message.textContent='';files.focus()};
 projects.onchange=updateVersions;versions.onchange=updateOptions;
 field('[data-import-use]').onclick=()=>choose(projects.value,versions.value,options.value);
 save.onclick=async()=>{
   const id=projects.value,optionId=current.value;
   save.disabled=true;message.textContent='正在保存阶段版本…';
   try{
     const versionId=await capture(id);
     if(!form.isConnected)return;
     updateProjects();projects.value=id;updateVersions();versions.value=versionId;updateOptions();options.value=optionId;
     choose(id,versionId,optionId);
   }catch(error){if(form.isConnected)message.textContent=error.message}
   finally{save.disabled=false}
 };
 updateProjects();
}
