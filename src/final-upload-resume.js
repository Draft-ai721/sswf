const ttl=24*60*60*1000;

export function mountUploadResume(form,account,scope='new'){
 if(!form||!account)return;
 const key='studio-final-upload/'+encodeURIComponent(account)+'/'+scope;
 let previous;
 try{previous=JSON.parse(sessionStorage.getItem(key))}catch{}
 const now=Date.now(),live=previous?.expiresAt>now?previous:null;
 const rows=new Map((live?.materials||[]).map(item=>[item.asset.id,item]));
 const out=form.querySelector('[data-uploaded-materials]');
 if(!out)return;
 if(live?.requestId)form.requestId=live.requestId;
 const fields=['title','focus','note'];
 for(const field of fields)if(typeof live?.values?.[field]==='string'&&form.elements[field])form.elements[field].value=live.values[field];
 const save=()=>{
   try{
     if(!rows.size&&!form.requestId)sessionStorage.removeItem(key);
     else sessionStorage.setItem(key,JSON.stringify({materials:[...rows.values()],requestId:form.requestId,expiresAt:now+ttl,
       values:Object.fromEntries(fields.filter(field=>form.elements[field]).map(field=>[field,form.elements[field].value]))}));
   }catch{/* Continue using the current form if browser storage is unavailable. */}
 };
 function show(){
   out.replaceChildren();
   for(const {name,asset} of rows.values()){
     const label=document.createElement('span'),button=document.createElement('button'),row=document.createElement('div');
     label.textContent=name+' · 原件已上传';button.textContent='移除';button.type='button';button.className='btn text';
     button.onclick=()=>{
       if(form.querySelector('[type=submit]').disabled)return;
       const files=form.elements.files;
       for(const [file,cached] of form.uploadCache||[])if(cached.id===asset.id){form.uploadCache.delete(file);files.value=''}
       rows.delete(asset.id);save();show();
     };
     row.className='row';row.append(label,button);out.append(row);
   }
 }
 form.resume={materials:()=>[...rows.values()].map(row=>row.asset),
   checkpoint(asset,name){rows.set(asset.id,{name,asset});save();show()},
   save,finish(){try{sessionStorage.removeItem(key)}catch{};rows.clear()}};
 show();
}
