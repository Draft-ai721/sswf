const valid=id=>typeof id==='string'&&/^[a-zA-Z0-9-]{1,80}$/.test(id);
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
async function get(bucket,key){
 const object=await bucket.get(key);
 return object?{value:await object.json(),etag:object.etag}:null;
}
function publicTemplate({owner,...visible}){return visible}
function field(value,max){return typeof value==='string'?value.trim().slice(0,max):''}

export async function courseTemplate(bucket,id){
 return valid(id)?(await get(bucket,'course-templates/'+id+'.json'))?.value:null;
}

export async function courseTemplatesApi(request,bucket,prefix,user,readJson){
 const pathname=new URL(request.url).pathname,match=pathname.match(/^\/api\/course-templates(?:\/([a-zA-Z0-9-]{1,80}))?$/);
 if(!match)return null;
 if(request.method==='GET'&&match[1]){
   const template=await courseTemplate(bucket,match[1]);
   return template?json({template:publicTemplate(template)}):json({error:'找不到此课程任务。'},404);
 }
 const key=prefix+'course-templates.json';
 if(request.method==='GET'){
   const directory=(await get(bucket,key))?.value||[];
   const items=await Promise.all(directory.map(id=>courseTemplate(bucket,id)));
   return json({templates:items.filter(item=>item?.owner===user).map(publicTemplate)});
 }
 if(request.method!=='POST'||match[1])return json({error:'课程模板操作不受支持。'},405);
 if(!request.headers.get('oai-authenticated-user-email'))return json({error:'账号身份确认后才可发布课程任务。'},403);
 const data=await readJson(request,10000);
 const id=data.requestId,name=field(data.name,100),brief=field(data.brief,3000),materials=field(data.materials,1200),deadline=field(data.deadline,35);
 const date=deadline&&new Date(deadline+'T00:00:00Z');
 if(!valid(id)||!name||!brief||deadline&&(!/^\d{4}-\d{2}-\d{2}$/.test(deadline)||!Number.isFinite(+date)||date.toISOString().slice(0,10)!==deadline))
   return json({error:'请填写课程名称与任务说明，并检查截止日期。'},400);
 const storage='course-templates/'+id+'.json';
 const template={id,name,brief,materials,deadline,owner:user,reviewer:field(decodeURIComponent(request.headers.get('oai-authenticated-user-name')||''),80)||'课程教师',rubric:data.rubric===true};
 const put=await bucket.put(storage,JSON.stringify(template),{onlyIf:{etagDoesNotMatch:'*'}});
 const actual=put?template:await courseTemplate(bucket,id);
 if(actual?.owner!==user||JSON.stringify(actual)!==JSON.stringify(template))return json({error:'课程任务编号已使用。'},409);
 for(let i=0;i<5;i++){
   const old=await get(bucket,key),directory=old?.value||[];
   if(directory.includes(id))return json({template:publicTemplate(actual)});
   if(await bucket.put(key,JSON.stringify([id,...directory]),{onlyIf:old?{etagMatches:old.etag}:{etagDoesNotMatch:'*'}}))
     return json({template:publicTemplate(actual)},201);
 }
 return json({error:'课程列表正在更新，请重试。'},409);
}
